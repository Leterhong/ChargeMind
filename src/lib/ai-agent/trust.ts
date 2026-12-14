import type { DataQualityAssessment } from "@/lib/ai-agent/types";

export type TrustLevel = "high" | "medium" | "low";

export interface TrustDimension {
  level: TrustLevel;
  score: number;
  reasons: string[];
}

export interface AgentTrust {
  data: TrustDimension;
  algorithm: TrustDimension;
  explanation: TrustDimension;
  investment: TrustDimension;
  /** 明确区分四类可信度，不合成"看起来很精确"的单一数字 */
  notes: string[];
}

const levelFromScore = (s: number): TrustLevel => (s >= 0.75 ? "high" : s >= 0.45 ? "medium" : "low");
const minLevel = (a: TrustLevel, b: TrustLevel): TrustLevel => (a === "low" || b === "low" ? "low" : a === "medium" || b === "medium" ? "medium" : "high");

/**
 * 服务端可信度计算（模型不能覆盖）。
 * - data：数据完整度 + 代表性 + 新鲜度
 * - algorithm：完整度 + 空间证据数量 + 候选有限性
 * - explanation：模型研判覆盖度 / 确定性模式
 * - investment：前三者最小值；数据代表性 low 或缺少运营数据时封顶
 */
export function computeTrust(opts: {
  quality: DataQualityAssessment | null;
  datasetCompleteness: number;
  datasetUpdatedAt?: string | null;
  evidenceCount: number;
  spatialEvidenceCount: number;
  candidateCount: number;
  modelJudgementComplete: boolean;
  mode: "model" | "deterministic" | "fallback" | "strategy";
}): AgentTrust {
  const q = opts.quality;
  const dataReasons: string[] = [];
  let dataScore = 0.4;
  if (q) {
    dataScore = Math.min(1, q.occupancy500m * 2 + (1 - q.topGridShare) * 0.4 + opts.datasetCompleteness * 0.3);
    dataReasons.push(`500m 格网占用 ${(q.occupancy500m * 100).toFixed(1)}%（越低代表样本越偏）`);
    dataReasons.push(`头部 5% 格网集中度 ${(q.topGridShare * 100).toFixed(0)}%`);
    dataReasons.push(`区县覆盖 ${q.districtsCovered} 个；缓存检索中心 ${q.cacheQueryCenters} 个`);
    if (q.level === "low") dataScore = Math.min(dataScore, 0.35);
  } else {
    dataReasons.push("缺少数据质量评估");
    dataScore = 0.2;
  }
  dataReasons.push(`数据集类别完整度 ${(opts.datasetCompleteness * 100).toFixed(0)}%`);
  if (opts.datasetUpdatedAt) dataReasons.push(`最后采集 ${opts.datasetUpdatedAt}`);

  const algoReasons: string[] = [];
  let algoScore = opts.datasetCompleteness * 0.5 + Math.min(0.4, opts.spatialEvidenceCount * 0.08) + (opts.candidateCount > 0 ? 0.1 : 0);
  if (opts.spatialEvidenceCount < 3) algoReasons.push(`空间分析证据仅 ${opts.spatialEvidenceCount} 条`);
  if (opts.candidateCount === 0) algoReasons.push("无候选区域（未做推荐）");
  algoReasons.push("算法为 spatial_v1，机会评分仅为空间代理");
  algoScore = Math.max(0, Math.min(1, algoScore));

  const expReasons: string[] = [];
  let expScore: number;
  if (opts.mode === "model" && opts.modelJudgementComplete) {
    expScore = 0.8;
    expReasons.push("模型对全部候选给出结构化研判与反向质疑");
  } else if (opts.mode === "model") {
    expScore = 0.55;
    expReasons.push("模型研判不完整（部分候选缺失）");
  } else {
    expScore = 0.4;
    expReasons.push(
      opts.mode === "fallback"
        ? "模型不可用，使用确定性解释"
        : opts.mode === "strategy"
          ? "策略引擎基于证据规则给出解释（未启用模型研判）"
          : "未启用模型，使用确定性解释",
    );
  }

  const dataLevel = levelFromScore(dataScore);
  const algoLevel = levelFromScore(algoScore);
  const expLevel = levelFromScore(expScore);
  let invLevel = minLevel(minLevel(dataLevel, algoLevel), expLevel);
  const invReasons: string[] = [];
  if (q?.level === "low") {
    invLevel = "low";
    invReasons.push("需求 POI 空间代表性低，结论必须降级");
  }
  if (!q || q.demandPoiCount < 100) {
    invLevel = "low";
    invReasons.push("需求样本不足");
  }
  invReasons.push("缺少车流、订单、电价、建设与运营成本，未做投资收益测算");
  invReasons.push("机会评分不是盈利能力，需实地与经营数据验证");
  const invScore = invLevel === "high" ? 0.8 : invLevel === "medium" ? 0.55 : 0.3;

  return {
    data: { level: dataLevel, score: Number(dataScore.toFixed(2)), reasons: dataReasons },
    algorithm: { level: algoLevel, score: Number(algoScore.toFixed(2)), reasons: algoReasons },
    explanation: { level: expLevel, score: Number(expScore.toFixed(2)), reasons: expReasons },
    investment: { level: invLevel, score: invScore, reasons: invReasons },
    notes: [
      "四类可信度分别计算，不合并成单一分数",
      "模型只能解释，不能修改可信度等级",
      "数据代表性低时，即使模型强烈推荐也会被服务端降级",
    ],
  };
}

/** 根据服务端可信度约束候选结论等级。 */
export function capRecommendation(
  rec: "recommend_visit" | "next_round" | "not_priority" | "insufficient",
  investmentLevel: TrustLevel,
): "recommend_visit" | "next_round" | "not_priority" | "insufficient" {
  if (investmentLevel === "low") {
    if (rec === "recommend_visit") return "next_round";
    return rec;
  }
  return rec;
}
