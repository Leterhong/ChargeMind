import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { DIMENSIONS, MODEL_VERSION, type DimensionResult, type MetricsSnapshot, type Weights } from "@/services/decision-engine";

/**
 * 决策证据链（Decision Evidence Chain）。
 *
 * 目标：任一条结论都能被第三方按"结论 → 维度 → 原始指标 → 数据来源 → 采集时间 → 公式 → 模型版本"
 * 逐级回溯，且不依赖任何 AI 生成内容。
 *
 * 设计约束：
 * - 证据只引用库内真实记录（DecisionScore / CandidateMetrics / FeasibilityRecord / ApiCallLog）；
 * - 缺失数据必须显式出现在 missing 列表，禁止用 0 或默认值填充；
 * - 每条原始指标都带 source 与 collectedAt，无法确定来源的宁可标记 unknown。
 */

export type EvidenceLevel = "conclusion" | "dimension" | "metric" | "source";

export interface EvidenceNode {
  id: string;
  level: EvidenceLevel;
  label: string;
  value: string;
  /** 数据来源标识（如 amap_webservice:place/around、db_poi_sample、manual_input） */
  source: string;
  /** 采集/产生时间（ISO）；无法确定时为 null */
  collectedAt: string | null;
  /** 该节点的产生方式：公式、规则或原始记录 */
  derivation: string;
  /** 缺失原因（仅当值为不可得时） */
  missingReason?: string;
  children?: EvidenceNode[];
}

export interface EvidenceChain {
  candidateId: string;
  candidateName: string;
  modelVersion: string;
  weightSnapshot: Weights | null;
  weightsNormalized: boolean;
  total: number | null;
  evaluableWeight: number | null;
  scoreId: string | null;
  batchId: string | null;
  scoredAt: string | null;
  /** 数据完整度来源说明 */
  completenessBasis: string;
  nodes: EvidenceNode[];
  missing: Array<{ item: string; reason: string; impact: string }>;
  /** 上游调用证据（证明数据真的取自哪里） */
  apiCalls: Array<{ endpoint: string; status: string; infocode: string | null; count: number | null; durationMs: number | null; createdAt: string }>;
  generatedAt: string;
}

/** 六维公式字典：与 decision-engine 的 norm 族一一对应，必须同步维护。 */
const FORMULAS: Record<string, { formula: string; threshold: string }> = {
  demand: {
    formula: "score = min(100, (住宅主体数_1km + 写字楼主体数_1km) / 40 × 100)",
    threshold: "饱和阈值 40 个主体（演示口径，未经业务验证）",
  },
  coverage: {
    formula: "score = min(100, 最近充电站直线距离 / 2000 × 100)",
    threshold: "2km 封顶；距离越远缺口越大 → 分数越高",
  },
  competition: {
    formula: "score = max(0, 100 − 500m内充电站数 × 20)",
    threshold: "每站扣 20 分，5 站归零",
  },
  accessibility: {
    formula: "score = clamp(0, 100, 100 − (驾车时长s − 600) / 1200 × 100)",
    threshold: "10 分钟内满分、30 分钟归零；仅用驾车实测，不用直线距离代替",
  },
  commercial: {
    formula: "score = min(100, (商场主体数_1km × 3 + 消费场景主体数_1km) / 25 × 100)",
    threshold: "商场系数 3 为驻留强度示意（未验证），饱和阈值 25",
  },
  feasibility: {
    formula: "硬约束不满足 → 0；否则 score = min(100, 租期年数 / 10 × 100)",
    threshold: "电力不满足 / 消防不合规 / 租期 < 5 年任一命中即 0 分",
  },
};

function dimensionNode(candidateId: string, d: DimensionResult): EvidenceNode {
  const f = FORMULAS[d.key];
  const rawPairs = Object.entries(d.raw ?? {})
    .map(([k, v]) => `${k}=${v === null ? "null" : String(v)}`)
    .join("，");
  return {
    id: `dim:${candidateId}:${d.key}`,
    level: "dimension",
    label: `${d.label}${d.evaluable ? `（${d.normalized}）` : "（不可评估）"}`,
    value: d.evaluable ? String(d.normalized) : "不可评估",
    source: "decision_engine:six_dim_v2",
    collectedAt: null,
    derivation: f ? `${f.formula}｜${f.threshold}` : "该维度无公式定义（需补齐引擎文档）",
    ...(d.evaluable ? {} : { missingReason: d.missingReason ?? "数据缺失" }),
    children: [
      {
        id: `metric:${candidateId}:${d.key}`,
        level: "metric",
        label: "原始指标",
        value: rawPairs || "无",
        source: "candidate_metrics_snapshot",
        collectedAt: null,
        derivation: d.evidence,
      },
    ],
  };
}

/**
 * 构建证据链。若候选从未评分，则返回 nodes 为空并给出明确 missing 说明，
 * 不生成任何占位结论。
 */
export async function buildEvidenceChain(candidateId: string): Promise<EvidenceChain> {
  const candidate = await prisma.candidate.findUnique({
    where: { id: candidateId },
    include: {
      metricsSnapshot: true,
      feasibility: true,
      decisionScores: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  if (!candidate) throw Errors.notFound("候选点");

  const score = candidate.decisionScores[0] ?? null;
  const snapshot = candidate.metricsSnapshot ? (candidate.metricsSnapshot.metrics as unknown as MetricsSnapshot) : null;
  const dims = score ? (score.dimensions as unknown as DimensionResult[]) : [];

  const apiCalls = await prisma.apiCallLog.findMany({ orderBy: { createdAt: "desc" }, take: 30 });

  const missing: EvidenceChain["missing"] = [];
  if (!score) {
    missing.push({ item: "六维评分记录", reason: "该候选从未执行评分", impact: "无结论可回溯，请先在智能选址页执行评分" });
  }
  if (!snapshot) {
    missing.push({ item: "周边指标快照", reason: "未执行周边取数", impact: "需求/覆盖/竞争/商业四个维度不可评估" });
  }
  if (!candidate.feasibility) {
    missing.push({ item: "建设可行性台账", reason: "电力/租期/消防未踏勘回填", impact: "可行性维度不可评估（不默认满分）" });
  }
  for (const d of dims) {
    if (!d.evaluable) {
      missing.push({ item: `${d.label}维度`, reason: d.missingReason ?? "数据缺失", impact: "该维度不计入总分，权重按可评估维度重新归一" });
    }
  }

  const nodes: EvidenceNode[] = [];
  if (score) {
    nodes.push({
      id: `conclusion:${candidate.id}`,
      level: "conclusion",
      label: `综合评分 ${score.total}（完整度 ${Math.round(score.evaluableWeight * 100)}%）`,
      value: String(score.total),
      source: `decision_score:${score.id}`,
      collectedAt: score.createdAt.toISOString(),
      derivation:
        "总分 = Σ(可评估维度标准化分 × 归一权重) / Σ(可评估维度权重)；" +
        `模型版本 ${score.model}；权重快照 ${JSON.stringify(score.weights)}`,
      children: dims.map((d) => {
        const node = dimensionNode(candidate.id, d);
        if (snapshot) {
          node.collectedAt = snapshot.computedAt ?? null;
          const metricChild = node.children?.[0];
          if (metricChild) {
            metricChild.source = (snapshot.sources ?? []).join(",") || "unknown";
            metricChild.collectedAt = snapshot.computedAt ?? null;
          }
        }
        return node;
      }),
    });
  }

  // 数据来源节点：把快照的 sources 与真实取数模式显式列出
  if (snapshot) {
    nodes.push({
      id: `source:${candidate.id}`,
      level: "source",
      label: "周边数据来源",
      value: (snapshot.sources ?? []).join("，"),
      source: snapshot.sourceMode ?? "unknown",
      collectedAt: snapshot.computedAt ?? null,
      derivation:
        `取数模式 ${snapshot.sourceMode ?? "unknown"}；已成功取数类别 ${(snapshot.queriedCategories ?? []).join("、") || "无"}；` +
        `充电站去重后 ${snapshot.chargingDistancesById?.length ?? 0} 条（含实时与库内样本按 POI ID 去重）`,
    });
  }

  const completenessBasis = snapshot
    ? `可评估权重占比 ${Math.round((score?.evaluableWeight ?? 0) * 100)}%；取数模式 ${
        snapshot.sourceMode === "amap_webservice"
          ? "全部类别实时取数"
          : snapshot.sourceMode === "partial_amap"
            ? "部分类别实时取数（失败类别不计入）"
            : "Web 服务不可用，仅库内样本"
      }`
    : "无指标快照，完整度为 0";

  return {
    candidateId: candidate.id,
    candidateName: candidate.name,
    modelVersion: score?.model ?? MODEL_VERSION,
    weightSnapshot: score ? (score.weights as unknown as Weights) : null,
    weightsNormalized: score
      ? Math.abs(
          Object.values(score.weights as unknown as Record<string, number>).reduce((s, w) => s + w, 0) - 1,
        ) < 1e-6
      : false,
    total: score?.total ?? null,
    evaluableWeight: score?.evaluableWeight ?? null,
    scoreId: score?.id ?? null,
    batchId: score?.batchId ?? null,
    scoredAt: score?.createdAt.toISOString() ?? null,
    completenessBasis,
    nodes,
    missing,
    apiCalls: apiCalls.map((a) => ({
      endpoint: a.endpoint,
      status: a.status,
      infocode: a.infocode,
      count: a.resultCount,
      durationMs: a.durationMs,
      createdAt: a.createdAt.toISOString(),
    })),
    generatedAt: new Date().toISOString(),
  };
}

/** 证据链转表格行，供报告与前端复用 */
export function flattenEvidence(chain: EvidenceChain): Array<{ level: string; label: string; value: string; source: string; collectedAt: string; derivation: string }> {
  const out: Array<{ level: string; label: string; value: string; source: string; collectedAt: string; derivation: string }> = [];
  const walk = (n: EvidenceNode, depth: number) => {
    out.push({
      level: `${"—".repeat(depth)}${depth > 0 ? " " : ""}${n.level}`,
      label: n.label,
      value: n.value,
      source: n.source,
      collectedAt: n.collectedAt ?? "未知",
      derivation: n.derivation + (n.missingReason ? `（缺失：${n.missingReason}）` : ""),
    });
    for (const c of n.children ?? []) walk(c, depth + 1);
  };
  for (const n of chain.nodes) walk(n, 0);
  return out;
}

/** 维度与权重的完整定义表（报告中对齐"可解释"要求） */
export function dimensionLegend() {
  return DIMENSIONS.map((d) => ({
    key: d.key,
    label: d.label,
    defaultWeight: d.defaultWeight,
    formula: FORMULAS[d.key]?.formula ?? "未定义",
    threshold: FORMULAS[d.key]?.threshold ?? "",
  }));
}
