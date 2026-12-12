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
  /** 输入项明细：用于解释"为什么不可评估" */
  inputs: { required: string[]; available: string[]; missing: string[] };
  /** 子类目部分成功（如 residential 成功、office 失败）：不计分，仅给参考值 */
  partial?: boolean;
  /** 参考分：仅用于展示"若有数据可能是什么水平"，**绝不进入总分** */
  provisionalScore?: number | null;
}

/** 候选点整体数据状态（V2.2 第六项） */
export type CandidateDataStatus = "complete" | "partial" | "insufficient";

export interface CompletenessBreakdown {
  /** 实际采集成功的项 */
  collected: string[];
  /** 应有项 */
  required: string[];
  missing: string[];
  /** collected.length / required.length，与评分权重完全无关 */
  ratio: number;
  status: CandidateDataStatus;
  reason: string;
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
  const chargingQueried = queried.has("charging_station");
  // V2.2 E1：子类目必须**全部**到齐才算可评估。
  // 之前用 `||`，residential 成功、office 失败时会把 office 当 0 计分 —— 等于因缺数据惩罚候选。
  const demandAvailable = ["residential", "office"].filter((k) => queried.has(k));
  const demandMissing = ["residential", "office"].filter((k) => !queried.has(k));
  const commercialAvailable = ["mall", "consumption"].filter((k) => queried.has(k));
  const commercialMissing = ["mall", "consumption"].filter((k) => !queried.has(k));

  // 1. 潜在需求：住宅+写字楼主体数（1km），线性饱和 cap=40 主体
  if (m && demandMissing.length === 0) {
    const residential = m.rings1km["residential"]?.subjects ?? 0;
    const office = m.rings1km["office"]?.subjects ?? 0;
    const raw = residential + office;
    results.push({
      key: "demand", label: "潜在需求",
      raw: { residentialSubjects1km: residential, officeSubjects1km: office, threshold: 40 },
      normalized: Math.round(norm.linearCap(raw, 40) * 10) / 10,
      evaluable: true,
      evidence: `周边真实取数（place/around 1km 环，主体=同名合并）：住宅 ${residential} + 写字楼 ${office}；饱和阈值40主体；取数时间 ${m.computedAt}`,
      inputs: { required: ["residential", "office"], available: demandAvailable, missing: [] },
    });
  } else {
    // 部分成功：给出参考分但**不计入总分**，避免只按一半数据惩罚候选
    const partial = m && demandAvailable.length > 0;
    const provisional = partial
      ? Math.round(norm.linearCap((m!.rings1km["residential"]?.subjects ?? 0) + (m!.rings1km["office"]?.subjects ?? 0), 40) * 10) / 10
      : null;
    results.push({
      key: "demand", label: "潜在需求", raw: {}, normalized: null, evaluable: false,
      evidence: partial
        ? `仅取到 ${demandAvailable.join("、")}，缺少 ${demandMissing.join("、")}；按口径不合并计算（参考分 ${provisional} 不进入总分）`
        : "无周边指标快照",
      missingReason: m ? `类别未成功取数：${demandMissing.join("、")}` : "尚未执行周边取数（需 Web 服务 Key）",
      inputs: { required: ["residential", "office"], available: demandAvailable, missing: demandMissing },
      partial: Boolean(partial),
      provisionalScore: provisional,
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
      inputs: { required: ["charging_station"], available: ["charging_station"], missing: [] },
    });
  } else if (m && chargingQueried && !hasChargingData) {
    // 查询成功但周边确实没有充电站：**不能**给 0 分（那是"覆盖很好"的错误结论），
    // 也不能凭空给 100 分；标记不可评估并说明原因，参考分仅作提示。
    results.push({
      key: "coverage", label: "设施覆盖缺口", raw: { chargingStationsInRadius: 0 }, normalized: null, evaluable: false,
      evidence: "充电站类别取数成功，但检索半径内没有任何充电站：缺口无法用“最近距离”量化",
      missingReason: "周边检索范围内无充电站，无法量化缺口（参考分 100 仅表示方向，不进入总分）",
      inputs: { required: ["charging_station"], available: ["charging_station"], missing: [] },
      partial: true,
      provisionalScore: 100,
    });
  } else {
    results.push({
      key: "coverage", label: "设施覆盖缺口", raw: {}, normalized: null, evaluable: false, evidence: "无充电设施距离数据",
      missingReason: m ? (chargingQueried ? "周边无充电站记录且库内无样本" : "充电站类别未成功取数") : "尚未取数",
      inputs: { required: ["charging_station"], available: chargingQueried ? ["charging_station"] : [], missing: chargingQueried ? [] : ["charging_station"] },
    });
  }

  // 3. 竞争密度：500m 内充电站数反向（已去重）
  if (m && (hasChargingData || chargingQueried)) {
    results.push({
      key: "competition", label: "竞争密度",
      raw: { chargingWithin500: m.chargingWithin500, penaltyPerStation: 20 },
      normalized: norm.competitionPenalty(m.chargingWithin500),
      evaluable: true,
      evidence: `500m 内充电站 ${m.chargingWithin500} 站（实时+库内按 POI ID 去重），每站扣20分；未含功率/价格维度`,
      inputs: { required: ["charging_station"], available: ["charging_station"], missing: [] },
    });
  } else {
    results.push({
      key: "competition", label: "竞争密度", raw: {}, normalized: null, evaluable: false, evidence: "无竞品数据",
      missingReason: m ? (chargingQueried ? "无充电站样本" : "充电站类别未成功取数") : "尚未取数",
      inputs: { required: ["charging_station"], available: chargingQueried ? ["charging_station"] : [], missing: chargingQueried ? [] : ["charging_station"] },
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
      inputs: { required: ["driving_route"], available: ["driving_route"], missing: [] },
    });
  } else {
    results.push({
      key: "accessibility", label: "交通可达性", raw: {}, normalized: null, evaluable: false, evidence: "无驾车实测",
      missingReason: "需执行道路可达性分析（Web 服务 Key 或前端插件通路回传）",
      inputs: { required: ["driving_route"], available: [], missing: ["driving_route"] },
    });
  }

  // 5. 商业场景：商场+消费场景主体数（1km），cap=25
  if (m && commercialMissing.length === 0) {
    const mall = m.rings1km["mall"]?.subjects ?? 0;
    const consumption = m.rings1km["consumption"]?.subjects ?? 0;
    const raw = mall * 3 + consumption; // 商场权重×3（驻留强度示意，系数为演示口径）
    results.push({
      key: "commercial", label: "商业场景",
      raw: { mallSubjects1km: mall, consumptionSubjects1km: consumption, threshold: 25 },
      normalized: Math.round(norm.linearCap(raw, 25) * 10) / 10,
      evaluable: true,
      evidence: `商场 ${mall}×3 + 消费场景 ${consumption}（1km 主体数；系数3为演示口径未经业务验证），饱和阈值25`,
      inputs: { required: ["mall", "consumption"], available: commercialAvailable, missing: [] },
    });
  } else {
    const partial = m && commercialAvailable.length > 0;
    const provisional = partial
      ? Math.round(norm.linearCap((m!.rings1km["mall"]?.subjects ?? 0) * 3 + (m!.rings1km["consumption"]?.subjects ?? 0), 25) * 10) / 10
      : null;
    results.push({
      key: "commercial", label: "商业场景", raw: {}, normalized: null, evaluable: false,
      evidence: partial
        ? `仅取到 ${commercialAvailable.join("、")}，缺少 ${commercialMissing.join("、")}；按口径不合并计算（参考分 ${provisional} 不进入总分）`
        : "无商业设施数据",
      missingReason: m ? `类别未成功取数：${commercialMissing.join("、")}` : "尚未取数",
      inputs: { required: ["mall", "consumption"], available: commercialAvailable, missing: commercialMissing },
      partial: Boolean(partial),
      provisionalScore: provisional,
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
      inputs: { required: ["power", "lease", "fire"], available: ["power", "lease", "fire"], missing: [] },
    });
  } else {
    results.push({
      key: "feasibility", label: "建设可行性", raw: {}, normalized: null, evaluable: false, evidence: "台账未回填完整",
      missingReason: "电力/租期/消防需踏勘回填，未回填不默认满分",
      inputs: { required: ["power", "lease", "fire"], available: [], missing: ["power", "lease", "fire"] },
    });
  }

  return results;
}

export interface EngineOutput {
  dimensions: DimensionResult[];
  total: number;
  /** 可评估维度的权重之和（0~1）。注意这是"评分覆盖度"，**不是**数据完整度 */
  evaluableWeight: number;
  /** 实际生效的归一化权重（和恒为 1） */
  weights: Weights;
  /** 输入权重是否被归一化调整 */
  weightsNormalized: boolean;
  modelVersion: string;
  // ===== V2.2：四个概念必须分开 =====
  /** 数据完整度：实际采集项 / 应有项，与权重无关 */
  dataCompleteness: CompletenessBreakdown;
  /** 可评估维度占比（可评估维度数 / 6） */
  evaluableRatio: number;
  /** 评分可信度 */
  confidence: "high" | "medium" | "low";
  confidenceReason: string;
}

/** 候选评分所依赖的「应有数据项」（V2.2 第六项，与权重无关） */
export const REQUIRED_DATA_ITEMS = [
  "residential",
  "office",
  "mall",
  "consumption",
  "charging_station",
  "driving_route",
  "feasibility",
] as const;

const ITEM_LABELS: Record<string, string> = {
  residential: "住宅小区",
  office: "办公楼宇",
  mall: "商业综合体",
  consumption: "消费场景",
  charging_station: "充电站",
  driving_route: "道路可达性实测",
  feasibility: "建设可行性台账",
};

/** 计算数据完整度与候选数据状态（只看"采到没采到"，不看权重） */
export function computeDataCompleteness(input: EngineInput, dimensions: DimensionResult[]): CompletenessBreakdown {
  const m = input.metrics;
  const queried = new Set<string>(m?.queriedCategories ?? []);
  const collected: string[] = [];
  for (const item of ["residential", "office", "mall", "consumption", "charging_station"] as const) {
    if (queried.has(item)) collected.push(item);
  }
  if (input.access && input.access.length > 0) collected.push("driving_route");
  const f = input.feasibility;
  if (f && f.powerCapacityOk !== null && f.landLeaseYears !== null && f.fireCompliant !== null) collected.push("feasibility");

  const required = [...REQUIRED_DATA_ITEMS];
  const missing = required.filter((r) => !collected.includes(r));
  const ratio = required.length > 0 ? Math.round((collected.length / required.length) * 1000) / 1000 : 0;

  const byKey: Record<string, DimensionResult | undefined> = {};
  for (const d of dimensions) byKey[d.key] = d;
  const coreEvaluable = ["demand", "coverage", "competition"].filter((k) => byKey[k]?.evaluable === true).length;

  let status: CandidateDataStatus;
  let reason: string;
  if (ratio < 0.5 || coreEvaluable <= 1) {
    status = "insufficient";
    reason = `数据严重不足：已采集 ${collected.length}/${required.length} 项，核心维度仅 ${coreEvaluable}/3 可评估 → 不参与正式排名`;
  } else if (ratio >= 0.85 && coreEvaluable === 3) {
    status = "complete";
    reason = `数据完整：已采集 ${collected.length}/${required.length} 项，核心维度 3/3 可评估`;
  } else {
    status = "partial";
    reason = `数据部分完整：已采集 ${collected.length}/${required.length} 项，核心维度 ${coreEvaluable}/3 可评估 → 可评估但需阅读风险提示`;
  }

  return { collected, required, missing, ratio, status, reason };
}

/** 可信度：综合完整度、可评估比例、部分成功维度数 */
export function assessConfidence(
  completeness: CompletenessBreakdown,
  dimensions: DimensionResult[],
): { level: "high" | "medium" | "low"; reason: string } {
  const evaluable = dimensions.filter((d) => d.evaluable).length;
  const partialCount = dimensions.filter((d) => d.partial === true).length;
  const reasons: string[] = [];

  if (completeness.ratio >= 0.85 && evaluable >= 5 && partialCount === 0) {
    return { level: "high", reason: `数据完整度 ${Math.round(completeness.ratio * 100)}%，${evaluable}/6 维度可评估，无部分取数` };
  }
  reasons.push(`数据完整度 ${Math.round(completeness.ratio * 100)}%`);
  reasons.push(`${evaluable}/6 维度可评估`);
  if (partialCount > 0) reasons.push(`${partialCount} 个维度存在部分类别缺数（未计分）`);
  if (completeness.ratio >= 0.5 && evaluable >= 3 && partialCount <= 2) {
    return { level: "medium", reason: reasons.join("；") };
  }
  return { level: "low", reason: `${reasons.join("；")}；结论仅作方向参考` };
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
  const emptyCompleteness: CompletenessBreakdown = {
    collected: [], required: [...REQUIRED_DATA_ITEMS], missing: [...REQUIRED_DATA_ITEMS],
    ratio: 0, status: "insufficient", reason: "未提供指标输入",
  };
  return {
    dimensions,
    total,
    evaluableWeight: Math.round((wsum / 1) * 1000) / 1000,
    weights: normalized,
    weightsNormalized,
    modelVersion: MODEL_VERSION,
    dataCompleteness: emptyCompleteness,
    evaluableRatio: Math.round((dimensions.filter((d) => d.evaluable).length / DIMENSIONS.length) * 1000) / 1000,
    confidence: "low",
    confidenceReason: "未提供指标输入",
  };
}

/**
 * 完整评估：维度 → 总分 → 完整度 → 可评估比例 → 可信度 → 候选状态。
 * 业务代码应优先使用本函数，避免只拿到 total 而漏掉可信度信息。
 */
export function evaluateCandidate(input: EngineInput, weights: Weights): EngineOutput {
  const dimensions = computeDimensions(input);
  const out = scoreWithWeights(dimensions, weights);
  const completeness = computeDataCompleteness(input, dimensions);
  const conf = assessConfidence(completeness, dimensions);
  return {
    ...out,
    dataCompleteness: completeness,
    evaluableRatio: Math.round((dimensions.filter((d) => d.evaluable).length / DIMENSIONS.length) * 1000) / 1000,
    confidence: conf.level,
    confidenceReason: conf.reason,
  };
}

/** 是否参与正式排名（数据严重不足者仅展示参考分） */
export function participatesInRanking(out: EngineOutput): boolean {
  return out.dataCompleteness.status !== "insufficient" && out.evaluableWeight > 0;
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
