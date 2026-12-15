import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { Errors, AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { requireCity } from "@/lib/city";
import { runTool, type ToolContext, type ToolName } from "@/lib/ai-agent/tools";
import { rulesForTask } from "@/lib/ai-agent/rule-versions";
import { createAgentReport } from "@/lib/ai-agent/report";
import { finalizeCandidateLifecycle } from "@/services/candidate-lifecycle";
import { getDataset } from "@/services/city-dataset";
import { computeTrust, type AgentTrust } from "@/lib/ai-agent/trust";
import { validateEvidenceIds } from "@/services/strategy-evidence";
import {
  deriveEvidenceRelations,
  isRuleHypothesis,
  markEvidenceUnattributable,
  ruleHypothesisCodes,
  type HypothesisEvaluationSnapshot,
  writeEvidenceAttribution,
} from "@/services/evidence-attribution";
import { replaceDecisionHypotheses } from "@/services/decision-attribution";
import { upsertDecisionGuarded, updateDecisionGuarded } from "@/services/decision-history";
import { adviseAdjustment, adviseHypotheses, adviseStrategy, challengeDecision, type AdvisorRuntime } from "@/services/strategy-advisor";
import type {
  AgentPlanStep,
  AgentRequirement,
  CandidateDraft,
  DataQualityAssessment,
  DuplicateAssessment,
} from "@/lib/ai-agent/types";
import type { SpatialAnalysisPayload } from "@/services/spatial-engine-service";

/**
 * V2.9 Phase 1：AI 策略决策引擎。
 *
 * 设计原则：
 * - 策略与假设都是**结构化数据**，可落库、可查询、可追溯，不是一段自然语言；
 * - 工具选择与执行顺序由「当前证据」驱动（假设成立/否定会插入新任务或跳过后续任务），
 *   不是固定流水线；
 * - 预算（轮次/工具次数/时长）由服务端强制，模型不能自行突破；
 * - 数据不足时主动停止调查并返回 insufficient_data，绝不生成候选或投资建议；
 * - 所有结论都必须挂到真实 AgentEvidence；服务端校验证据归属（同一任务、同一城市）。
 */

export type StrategyTaskStatus = "pending" | "running" | "completed" | "failed" | "blocked" | "skipped";
export type HypothesisStatus = "pending" | "supported" | "rejected" | "inconclusive";
export type DecisionType = "recommended" | "conditional" | "further_investigation" | "not_recommended" | "insufficient_data";

/** V2.10 Phase 0.1：策略任务的显式类型，综合任务不因没有工具证据判失败。 */
export type StrategyTaskType = "investigation" | "synthesis" | "validation" | "review";

export interface DecisionHypothesisUsage {
  code: string;
  usageType: "supports_decision" | "opposes_decision" | "risk_constraint" | "not_adopted" | "inconclusive";
  rationale: string;
}

export interface EngineBudget {
  maxRounds: number;
  maxToolCalls: number;
  maxMinutes: number;
}

interface PlanSeed {
  strategyId: string;
  taskType?: StrategyTaskType;
  title: string;
  objective: string;
  hypothesisCode: string | null;
  requiredTools: ToolName[];
  dependencies: string[];
  priority: number;
  successCriteria: string[];
  stopConditions: string[];
}

interface HypothesisSeed {
  code: string;
  statement: string;
  source: "requirement" | "rule" | "model";
  criteria: string[];
  tools: ToolName[];
}

export interface HypothesisEvaluation {
  status: HypothesisStatus;
  conclusion: string;
  confidence: "high" | "medium" | "low";
  supportingEvidenceIds: string[];
  opposingEvidenceIds: string[];
  unresolved: string[];
}

export interface RiskItem {
  code: string;
  label: string;
  severity: "high" | "medium" | "low";
  detail: string;
  evidenceIds: string[];
}

export interface CandidateRiskAssessment {
  candidateId: string;
  rank: number;
  name: string;
  strengths: string[];
  weaknesses: string[];
  risks: RiskItem[];
  counterEvidence: string[];
  unverified: string[];
  notRecommendedReasons: string[];
}

export interface RiskAssessment {
  candidates: CandidateRiskAssessment[];
  overallRisks: RiskItem[];
  counterQuestions: string[];
  unverified: string[];
  dataGaps: string[];
  generatedAt: string;
}

export interface StrategyDecisionResult {
  decisionType: DecisionType;
  recommendedCandidateId: string | null;
  rationale: string;
  conditions: string[];
  nextActions: string[];
  confidence: "high" | "medium" | "low";
  evidenceIds: string[];
  /** 服务端实际使用/未采用的假设；由 decideFromEvidence 的分支显式产生，不从证据交集推断 */
  hypothesisUsage?: DecisionHypothesisUsage[];
}

class BudgetExhaustedError extends AppError {
  constructor(message: string) {
    super("BUDGET_EXHAUSTED", message, 429);
    this.name = "BudgetExhaustedError";
  }
}

const TOOL_TIMEOUT_MS = 30000;

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Errors.upstream(`${label}（超时 ${ms}ms）`)), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

function errorMessage(e: unknown): string {
  if (e instanceof AppError) return e.message;
  if (e instanceof Error) return e.message.slice(0, 300);
  return "任务执行失败（未知错误）";
}

function parseBudget(raw: unknown): EngineBudget {
  const b = (raw ?? {}) as { maxToolCalls?: unknown; maxMinutes?: unknown; maxRounds?: unknown };
  const clamp = (v: unknown, def: number, min: number, max: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
  };
  return {
    maxRounds: clamp(b.maxRounds, 3, 1, 6),
    maxToolCalls: clamp(b.maxToolCalls, 24, 6, 30),
    maxMinutes: clamp(b.maxMinutes, 3, 1, 10),
  };
}

/** 运行代次校验：取消/重试会改变 status 与 startedAt，旧协程必须立即退出。 */
async function isSuperseded(taskId: string, startedAt: Date): Promise<boolean> {
  const row = await prisma.agentTask.findUnique({ where: { id: taskId }, select: { status: true, startedAt: true } });
  if (!row) return true;
  if (row.status !== "running") return true;
  if (!row.startedAt || row.startedAt.getTime() !== startedAt.getTime()) return true;
  return false;
}

function toolArgs(strategyId: string, req: AgentRequirement, ctx: ToolContext): Record<string, unknown> {
  switch (strategyId) {
    case "S2":
      return { gridM: req.gridM, categories: req.categories };
    case "S2b":
      // 动态调整：用更细格网 + 全类别复核需求是否只是局部集中
      return { gridM: 500, categories: undefined };
    case "S3":
      return { radii: [...new Set([500, req.radiusM, 1000, 2000])].sort((a, b) => a - b), gridM: req.gridM };
    case "S4":
      return { radii: [500, 1000, 2000] };
    case "S4b": {
      const candidates = ctx.artifacts.candidates ?? [];
      const worst = [...candidates].sort((a, b) => {
        const af = Number(a.metrics.facilityWithinRadius ?? 0);
        const bf = Number(b.metrics.facilityWithinRadius ?? 0);
        if (bf !== af) return bf - af;
        return Number(a.metrics.nearestFacilityM ?? 9999) - Number(b.metrics.nearestFacilityM ?? 9999);
      })[0];
      return worst ? { radii: [500, 1000, 2000], lng: worst.centerLng, lat: worst.centerLat } : { radii: [500, 1000, 2000] };
    }
    case "S5":
      return { radiusM: req.radiusM, gridM: req.gridM };
    case "S6":
      return { radiusM: req.radiusM, gridM: req.gridM };
    case "S7":
      return { count: req.targetCount ?? 3 };
    default:
      return {};
  }
}

/** 初始策略：与需求绑定，可被证据修正（后续动态插入任务）。 */
function buildSeeds(req: AgentRequirement): { seeds: PlanSeed[]; hypotheses: HypothesisSeed[] } {
  const focus: string[] = [];
  if (req.categories.includes("residential")) focus.push("住宅区需求");
  if (req.categories.includes("office")) focus.push("办公需求");
  if (req.categories.includes("mall") || req.categories.includes("consumption")) focus.push("商业/消费停留");
  if (req.districts.length > 0) focus.push(`限定区县：${req.districts.join("、")}`);
  const focusText = focus.length > 0 ? focus.join("、") : "全类别需求代理解读";

  const hypotheses: HypothesisSeed[] = [
    {
      code: "H1",
      statement: `当前城市数据足以支撑「${focusText}」选址推荐（设施与需求样本达到最低分析门槛）`,
      source: "rule",
      criteria: ["数据集类别完整度 ≥ 50%", "充电设施 ≥ 30 个", "需求 POI ≥ 100 条"],
      tools: ["get_city_dataset", "get_city_data_quality"],
    },
    {
      code: "H2",
      statement: "需求 POI 在空间上具有代表性，不是集中在少数检索中心附近",
      source: "rule",
      criteria: ["500m 格网占用率 ≥ 12%", "头部 5% 格网集中度 ≤ 60%"],
      tools: ["get_city_data_quality", "analyze_density"],
    },
    {
      code: "H3",
      statement: "调查范围内存在真实供给缺口（现有充电设施未充分覆盖）",
      source: "rule",
      criteria: ["1000m 半径覆盖率 < 85%"],
      tools: ["analyze_coverage"],
    },
    {
      code: "H4",
      statement: "候选区域竞争强度可接受，不是被现有设施高强度覆盖",
      source: "rule",
      criteria: ["竞争重叠比例 < 50%", "候选服务半径内站点数 < 8"],
      tools: ["analyze_competition"],
    },
    {
      code: "H5",
      statement: "高等级服务盲区是真实缺口，而不是需求数据缺失造成的假盲区",
      source: "rule",
      criteria: ["存在高/中等级盲区", "数据不足网格占比 < 50%"],
      tools: ["analyze_blindspots"],
    },
    {
      code: "H6",
      statement: "候选区域之间存在可区分的空间优势差异（不是同质化排名）",
      source: "rule",
      criteria: ["候选 ≥ 2 个", "最高与最低机会分差 ≥ 5"],
      tools: ["analyze_opportunities", "search_candidate_areas"],
    },
    {
      code: "H7",
      statement: "推荐结论不依赖未经验证的关键假设（代表性、竞争、收益口径）",
      source: "rule",
      criteria: ["需求代表性非 low", "候选竞争经过复核", "收益相关缺口已明示"],
      tools: ["compare_candidate_areas", "get_candidate_risks"],
    },
  ];

  const seeds: PlanSeed[] = [
    {
      strategyId: "S1",
      title: "数据基线与可用性核查",
      objective: "确认城市数据集状态、需求样本量与空间代表性，决定本次调查能否继续",
      hypothesisCode: "H1",
      requiredTools: ["get_city_dataset", "get_city_data_quality"],
      dependencies: [],
      priority: 100,
      successCriteria: ["取得数据集状态与数据质量评估", "H1 有明确结论"],
      stopConditions: ["数据不足（H1 被否定）时停止后续空间调查，直接给出数据不足结论"],
    },
    {
      strategyId: "S2",
      title: "需求空间分布与代表性验证",
      objective: "验证需求 POI 是否具有空间代表性，识别局部集中与偏置",
      hypothesisCode: "H2",
      requiredTools: ["analyze_density"],
      dependencies: ["S1"],
      priority: 92,
      successCriteria: ["得到需求密度热点与类别构成", "H2 有明确结论"],
      stopConditions: ["若代表性被否定，转入更细格网的集中度复核（S2b）"],
    },
    {
      strategyId: "S3",
      title: "供给覆盖与缺口验证",
      objective: "计算多半径覆盖率，验证是否真的存在供给缺口",
      hypothesisCode: "H3",
      requiredTools: ["analyze_coverage"],
      dependencies: ["S1"],
      priority: 86,
      successCriteria: ["得到各半径覆盖率", "H3 有明确结论"],
      stopConditions: ["覆盖率已很高时降低机会结论强度"],
    },
    {
      strategyId: "S4",
      title: "竞争结构与重叠验证",
      objective: "识别现有充电设施密度、最近站距离与重叠覆盖，验证竞争假设",
      hypothesisCode: "H4",
      requiredTools: ["analyze_competition"],
      dependencies: ["S1"],
      priority: 80,
      successCriteria: ["得到多半径站点数与最近站距离", "H4 有明确结论"],
      stopConditions: ["候选出现高强度重叠时，追加候选点级复核（S4b）"],
    },
    {
      strategyId: "S5",
      title: "服务盲区真实性核查",
      objective: "确认盲区等级构成，区分真实缺口与数据不足造成的假盲区",
      hypothesisCode: "H5",
      requiredTools: ["analyze_blindspots"],
      dependencies: ["S2", "S3"],
      priority: 72,
      successCriteria: ["得到盲区等级与数据不足占比", "H5 有明确结论"],
      stopConditions: ["数据不足网格占比过高时，不将盲区作为推荐依据"],
    },
    {
      strategyId: "S6",
      title: "空间机会评分",
      objective: "按需求/缺口/竞争/完整度计算机会区域，作为候选筛选输入",
      hypothesisCode: "H6",
      requiredTools: ["analyze_opportunities"],
      dependencies: ["S2", "S3", "S4"],
      priority: 68,
      successCriteria: ["得到可评估机会区域与评分公式", "H6 有明确结论"],
      stopConditions: ["数据完整度不足时，不把评分当作收益或投资结论"],
    },
    {
      strategyId: "S7",
      title: "候选区域筛选",
      objective: "按约束筛选候选区域，数量不足时如实返回，不凑数",
      hypothesisCode: "H6",
      requiredTools: ["search_candidate_areas"],
      dependencies: ["S6"],
      priority: 62,
      successCriteria: ["候选数量与约束一致", "候选置信度已按数据代表性降级"],
      stopConditions: ["数据不足时禁止生成候选"],
    },
    {
      strategyId: "S8",
      title: "候选比较与反向质疑",
      objective: "横向比较候选，汇总风险与待调查事项，形成反向证据",
      hypothesisCode: "H7",
      requiredTools: ["compare_candidate_areas", "get_candidate_risks"],
      dependencies: ["S7"],
      priority: 56,
      successCriteria: ["得到推荐排序与风险清单", "H7 有明确结论"],
      stopConditions: ["候选为空时跳过"],
    },
    {
      strategyId: "S9",
      taskType: "synthesis",
      title: "风险研判与反向质疑",
      objective: "逐候选检查数据充分性、代表性、竞争、边界与未验证假设",
      hypothesisCode: null,
      requiredTools: [],
      dependencies: ["S8"],
      priority: 48,
      successCriteria: ["每个候选都有结构化风险与未验证事项"],
      stopConditions: ["无候选时仍输出整体数据缺口"],
    },
    {
      strategyId: "S10",
      taskType: "synthesis",
      title: "证据驱动决策",
      objective: "基于真实证据与可信度给出推荐/有条件/待补充调查/不推荐/数据不足",
      hypothesisCode: null,
      requiredTools: [],
      dependencies: ["S9"],
      priority: 40,
      successCriteria: ["决策类型有依据", "证据 ID 全部属于本任务"],
      stopConditions: ["证据不足时返回 insufficient_data，不强行推荐"],
    },
  ];

  return { seeds, hypotheses };
}

/** V2.9 Phase 2：供模型驱动路径复用同一套 H1–H7 假设与任务语义。 */
export function buildStrategySeeds(req: AgentRequirement) {
  return buildSeeds(req);
}

function planSnapshot(tasks: Array<{ strategyId: string; title: string; status: string; priority: number }>): Array<{ strategyId: string; title: string; status: string; priority: number }> {
  return tasks.map((t) => ({ strategyId: t.strategyId, title: t.title, status: t.status, priority: t.priority }));
}

async function syncTaskPlan(taskId: string, planId: string): Promise<number> {
  const rows = await prisma.strategyTask.findMany({ where: { planId }, orderBy: { orderIndex: "asc" } });
  const steps: AgentPlanStep[] = rows.map((t) => ({
    key: t.strategyId,
    title: t.title,
    tool: (t.requiredTools as string[])[0] ?? null,
    status: t.status as AgentPlanStep["status"],
    summary: t.summary ?? undefined,
    error: t.error ?? undefined,
    startedAt: t.startedAt?.toISOString(),
    finishedAt: t.finishedAt?.toISOString(),
  }));
  const done = rows.filter((t) => ["completed", "skipped", "failed"].includes(t.status)).length;
  const progress = rows.length > 0 ? Math.round((done / rows.length) * 100) : 0;
  await prisma.agentTask.update({ where: { id: taskId }, data: { plan: steps as unknown as object, progress } });
  return progress;
}

/**
 * S7 完成时立即物化候选，而不是等到 S10 结束。
 * 这样后续 S8/S9 失败后重试时，候选不会因进程内存丢失而消失，
 * 也不会因 retry 清空派生结果而重复筛选。按 rank 做幂等 upsert。
 */
async function persistCandidateDrafts(taskId: string, cityAdcode: string, drafts: CandidateDraft[], evidenceId: string | null): Promise<void> {
  for (const d of drafts) {
    const data = {
      cityAdcode,
      name: d.name,
      districtName: d.districtName,
      districtBasis: d.districtBasis,
      centerLng: d.centerLng,
      centerLat: d.centerLat,
      cellM: d.cellM,
      score: d.score,
      grade: d.grade,
      confidence: d.confidence,
      metrics: d.metrics as unknown as object,
      coverage: (d.coverage ?? {}) as unknown as object,
      competition: (d.competition ?? {}) as unknown as object,
      strengths: d.strengths as unknown as object,
      risks: d.risks as unknown as object,
      investigations: d.investigations as unknown as object,
      evidenceId,
    };
    const existing = await prisma.agentCandidate.findFirst({ where: { taskId, rank: d.rank }, select: { id: true } });
    if (existing) {
      await prisma.agentCandidate.update({ where: { id: existing.id }, data });
    } else {
      await prisma.agentCandidate.create({ data: { taskId, rank: d.rank, ...data, aiJudgement: Prisma.JsonNull } });
    }
  }
}


async function recordAdjustment(opts: {
  planId: string;
  taskId: string;
  round: number;
  trigger: string;
  reason: string;
  before: unknown;
  after: unknown;
  evidenceIds: string[];
  modelCall?: boolean;
}): Promise<string> {
  const row = await prisma.strategyAdjustment.create({
    data: {
      planId: opts.planId,
      taskId: opts.taskId,
      round: opts.round,
      trigger: opts.trigger,
      source: "rule",
      eventType: "strategy_change",
      reason: opts.reason,
      beforePlan: opts.before as unknown as object,
      afterPlan: opts.after as unknown as object,
      triggerEvidenceIds: opts.evidenceIds as unknown as object,
      modelCall: opts.modelCall ?? false,
    },
  });
  return row.id;
}

async function addDynamicTask(opts: {
  plan: { id: string; taskId: string; round: number };
  seed: PlanSeed;
  evidenceIds: string[];
  reason: string;
  trigger: string;
  allTasks: Array<{ strategyId: string; title: string; status: string; priority: number }>;
}): Promise<void> {
  const exists = await prisma.strategyTask.findFirst({ where: { planId: opts.plan.id, strategyId: opts.seed.strategyId } });
  if (exists) return;
  const maxOrder = opts.allTasks.length;
  await prisma.strategyTask.create({
    data: {
      planId: opts.plan.id,
      taskId: opts.plan.taskId,
      strategyId: opts.seed.strategyId,
      taskType: opts.seed.taskType ?? "investigation",
      title: opts.seed.title,
      objective: opts.seed.objective,
      hypothesisCode: opts.seed.hypothesisCode,
      requiredTools: opts.seed.requiredTools as unknown as object,
      dependencies: opts.seed.dependencies as unknown as object,
      priority: opts.seed.priority,
      status: "pending",
      successCriteria: opts.seed.successCriteria as unknown as object,
      stopConditions: opts.seed.stopConditions as unknown as object,
      round: opts.plan.round + 1,
      orderIndex: maxOrder + 1,
    },
  });
  await prisma.strategyPlan.update({ where: { id: opts.plan.id }, data: { round: opts.plan.round + 1 } });
  opts.plan.round += 1;
  const adjustmentId = await recordAdjustment({
    planId: opts.plan.id,
    taskId: opts.plan.taskId,
    round: opts.plan.round,
    trigger: opts.trigger,
    reason: opts.reason,
    before: planSnapshot(opts.allTasks),
    after: [...planSnapshot(opts.allTasks), { strategyId: opts.seed.strategyId, title: opts.seed.title, status: "pending", priority: opts.seed.priority }],
    evidenceIds: opts.evidenceIds,
  });
  // 关联调整与执行任务：任务完成后可回写 executed/failed，避免长期停留在 approved。
  await prisma.strategyTask.update({
    where: { planId_strategyId: { planId: opts.plan.id, strategyId: opts.seed.strategyId } },
    data: { adjustmentId },
  });
}

/** 按当前 artifacts 计算假设结论；没有证据时必须返回 inconclusive。 */
export function evaluateHypothesis(
  code: string,
  ctx: ToolContext,
  toolEvidence: Map<string, string[]>,
): HypothesisEvaluation {
  const quality: DataQualityAssessment | undefined = ctx.artifacts.quality;
  const duplicates: DuplicateAssessment | undefined = ctx.artifacts.duplicates;
  const dataset = ctx.artifacts.dataset;
  const density = ctx.artifacts.density?.result as
    | { categoryTotals: Record<string, number>; hotspots: Array<{ totalCount: number; counts: Record<string, number> }> }
    | undefined;
  const coverage = ctx.artifacts.coverage?.result as { radii: Array<{ radiusM: number; coverageRatio: number }> } | undefined;
  const competition = ctx.artifacts.competition?.result as
    | { radii: Array<{ radiusM: number; facilityCount: number; nearestM: number | null }>; overlapRatio: number }
    | undefined;
  const blindspots = ctx.artifacts.blindspots?.result as
    | { summary: Record<string, number> }
    | undefined;
  const candidates = ctx.artifacts.candidates ?? [];
  const ev = (key: string) => toolEvidence.get(key) ?? [];

  switch (code) {
    case "H1": {
      if (!quality) {
        return {
          status: "inconclusive",
          conclusion: "尚未取得数据质量评估，无法判断数据是否足以支撑推荐。",
          confidence: "low",
          supportingEvidenceIds: [],
          opposingEvidenceIds: ev("get_city_dataset"),
          unresolved: ["缺少 get_city_data_quality 结果"],
        };
      }
      const completeness = dataset?.completeness ?? 0;
      if (quality.sufficient) {
        return {
          status: "supported",
          conclusion: `数据达到最低分析门槛：设施 ${quality.facilityCount} 个、需求 POI ${quality.demandPoiCount} 条、类别完整度 ${(completeness * 100).toFixed(0)}%。`,
          confidence: quality.facilityCount >= 200 && quality.demandPoiCount >= 300 ? "high" : "medium",
          supportingEvidenceIds: [...ev("get_city_dataset"), ...ev("get_city_data_quality")],
          opposingEvidenceIds: [],
          unresolved: quality.level === "low" ? ["需求代表性为 low：可以分析但不能给出强推荐"] : [],
        };
      }
      return {
        status: "rejected",
        conclusion: `数据未达到最低分析门槛：设施 ${quality.facilityCount} 个（需 ≥30）、需求 POI ${quality.demandPoiCount} 条（需 ≥100）、类别完整度 ${(completeness * 100).toFixed(0)}%（需 ≥50%）。已停止候选筛选与推荐。`,
        confidence: "high",
        supportingEvidenceIds: [],
        opposingEvidenceIds: [...ev("get_city_dataset"), ...ev("get_city_data_quality")],
        unresolved: ["需要先完成该城市数据采集或更换有数据的城市"],
      };
    }
    case "H2": {
      if (!quality) {
        return { status: "inconclusive", conclusion: "缺少数据质量评估，无法判断需求代表性。", confidence: "low", supportingEvidenceIds: [], opposingEvidenceIds: [], unresolved: ["缺少数据质量评估"] };
      }
      const densityPoiTotal = density ? Object.values(density.categoryTotals ?? {}).reduce((a, b) => a + b, 0) : 0;
      if (!density && quality.demandPoiCount === 0) {
        return { status: "inconclusive", conclusion: "没有需求 POI，无法判断代表性。", confidence: "low", supportingEvidenceIds: [], opposingEvidenceIds: [], unresolved: ["需求 POI 为 0"] };
      }
      const concentrated = quality.topGridShare > 0.6 || quality.occupancy500m < 0.12;
      const evidenceIds = [...ev("get_city_data_quality"), ...ev("analyze_density")];
      if (!concentrated) {
        return {
          status: "supported",
          conclusion: `需求分布相对分散：500m 格网占用 ${(quality.occupancy500m * 100).toFixed(1)}%，头部 5% 格网集中度 ${(quality.topGridShare * 100).toFixed(0)}%。`,
          confidence: density ? "medium" : "low",
          supportingEvidenceIds: evidenceIds,
          opposingEvidenceIds: [],
          unresolved: density ? [] : ["缺少密度分析交叉验证"],
        };
      }
      if (!density) {
        return {
          status: "inconclusive",
          conclusion: `数据质量问题指向需求偏置（占用 ${(quality.occupancy500m * 100).toFixed(1)}%、集中度 ${(quality.topGridShare * 100).toFixed(0)}%），但尚未执行密度分析，无法判断是局部集中还是整体缺失。`,
          confidence: "medium",
          supportingEvidenceIds: [],
          opposingEvidenceIds: ev("get_city_data_quality"),
          unresolved: ["需要密度分析确认集中位置与程度"],
        };
      }
      const demandPoiTotal = densityPoiTotal || quality.demandPoiCount;
      const top = [...(density.hotspots ?? [])].sort((a, b) => b.totalCount - a.totalCount)[0];
      const topShare = top && demandPoiTotal > 0 ? top.totalCount / demandPoiTotal : 0;
      return {
        status: "rejected",
        conclusion: `需求 POI 存在明显空间偏置：500m 格网占用 ${(quality.occupancy500m * 100).toFixed(1)}%，头部 5% 格网集中 ${(quality.topGridShare * 100).toFixed(0)}%，最大热点格网占本次需求样本 ${(topShare * 100).toFixed(1)}%。不能把 POI 数量直接当作全区需求。`,
        confidence: topShare > 0.3 ? "high" : "medium",
        supportingEvidenceIds: [],
        opposingEvidenceIds: evidenceIds,
        unresolved: ["缺少真实车流/订单来校准需求", "需求 POI 来自周边检索缓存，参考范围有限"],
      };
    }
    case "H3": {
      if (!coverage) {
        return { status: "inconclusive", conclusion: "尚未取得覆盖分析结果。", confidence: "low", supportingEvidenceIds: [], opposingEvidenceIds: [], unresolved: ["缺少覆盖分析"] };
      }
      const r1000 = coverage.radii.find((r) => r.radiusM === 1000) ?? coverage.radii[0];
      const ratio = r1000?.coverageRatio ?? 0;
      const ids = ev("analyze_coverage");
      if (ratio >= 0.85) {
        return {
          status: "rejected",
          conclusion: `现有设施在 ${r1000?.radiusM ?? 1000}m 口径下覆盖率 ${(ratio * 100).toFixed(0)}%，全域供给缺口不成立；后续应以局部缺口与竞争结构为主。`,
          confidence: "medium",
          supportingEvidenceIds: [],
          opposingEvidenceIds: ids,
          unresolved: ["覆盖率为并集口径，不代表单站利用率"],
        };
      }
      return {
        status: "supported",
        conclusion: `现有设施在 ${r1000?.radiusM ?? 1000}m 口径下覆盖率 ${(ratio * 100).toFixed(0)}%，存在可调查的覆盖缺口。`,
        confidence: ratio < 0.6 ? "high" : "medium",
        supportingEvidenceIds: ids,
        opposingEvidenceIds: [],
        unresolved: ["覆盖缺口不等于可建或可盈利，需要实地与经营数据"],
      };
    }
    case "H4": {
      if (!competition) {
        return { status: "inconclusive", conclusion: "尚未取得竞争分析结果。", confidence: "low", supportingEvidenceIds: [], opposingEvidenceIds: [], unresolved: ["缺少竞争分析"] };
      }
      const ids = [...ev("analyze_competition"), ...ev("analyze_competition@candidate")];
      const heavy = competition.overlapRatio >= 0.5;
      const dense = competition.radii.some((r) => r.radiusM <= 1000 && r.facilityCount >= 12);
      if (heavy || dense) {
        return {
          status: "rejected",
          conclusion: `竞争强度偏高：重叠覆盖 ${(competition.overlapRatio * 100).toFixed(0)}%，${competition.radii.map((r) => `${r.radiusM}m ${r.facilityCount} 站`).join(" / ")}。不能仅凭需求密度判断可进入。`,
          confidence: "medium",
          supportingEvidenceIds: [],
          opposingEvidenceIds: ids,
          unresolved: ["缺少枪数/功率/价格/利用率，竞争只反映空间分布"],
        };
      }
      return {
        status: "supported",
        conclusion: `竞争强度未达否定阈值：重叠覆盖 ${(competition.overlapRatio * 100).toFixed(0)}%，最近站 ${competition.radii.find((r) => r.radiusM === 1000)?.nearestM ?? "未知"}m。`,
        confidence: "medium",
        supportingEvidenceIds: ids,
        opposingEvidenceIds: [],
        unresolved: ["未获取场站运营数据，无法评估真实竞争压力"],
      };
    }
    case "H5": {
      if (!blindspots) {
        return { status: "inconclusive", conclusion: "尚未取得盲区分析结果。", confidence: "low", supportingEvidenceIds: [], opposingEvidenceIds: [], unresolved: ["缺少盲区分析"] };
      }
      const s = blindspots.summary ?? {};
      const insufficient = Number(s.insufficient ?? 0);
      const real = Number(s.high ?? 0) + Number(s.medium ?? 0) + Number(s.low ?? 0);
      const ids = ev("analyze_blindspots");
      if (real === 0 && insufficient > 0) {
        return {
          status: "rejected",
          conclusion: `盲区全部为「数据不足」（${insufficient} 个），不存在可评估的真实盲区；不能把数据缺失当作机会。`,
          confidence: "high",
          supportingEvidenceIds: [],
          opposingEvidenceIds: ids,
          unresolved: ["需要补充需求数据后重新评估盲区"],
        };
      }
      if (insufficient > 0 && real > 0 && insufficient / (real + insufficient) >= 0.5) {
        return {
          status: "inconclusive",
          conclusion: `盲区中数据不足占 ${insufficient}/${real + insufficient}，真实缺口与数据缺失混杂，盲区只能作为线索。`,
          confidence: "low",
          supportingEvidenceIds: ids,
          opposingEvidenceIds: ids,
          unresolved: ["需要补齐数据不足网格的需求样本"],
        };
      }
      return {
        status: "supported",
        conclusion: `存在可评估盲区：高 ${s.high ?? 0} / 中 ${s.medium ?? 0} / 低 ${s.low ?? 0}，数据不足 ${insufficient}。`,
        confidence: "medium",
        supportingEvidenceIds: ids,
        opposingEvidenceIds: [],
        unresolved: ["盲区仍需现场车流验证"],
      };
    }
    case "H6": {
      if (!ctx.artifacts.opportunity) {
        return { status: "inconclusive", conclusion: "尚未取得机会评分结果。", confidence: "low", supportingEvidenceIds: [], opposingEvidenceIds: [], unresolved: ["缺少机会分析"] };
      }
      if (candidates.length === 0) {
        return {
          status: "rejected",
          conclusion: "没有满足约束的候选区域，无法证明候选之间存在空间优势差异。",
          confidence: "medium",
          supportingEvidenceIds: [],
          opposingEvidenceIds: ev("search_candidate_areas"),
          unresolved: ["可放宽约束或补充数据后重新筛选"],
        };
      }
      if (candidates.length === 1) {
        return {
          status: "inconclusive",
          conclusion: `仅有 1 个候选（${candidates[0]!.name}），无法比较区域间优势差异。`,
          confidence: "low",
          supportingEvidenceIds: ev("search_candidate_areas"),
          opposingEvidenceIds: [],
          unresolved: ["缺少对照候选"],
        };
      }
      const scores = candidates.map((c) => c.score);
      const diff = Math.max(...scores) - Math.min(...scores);
      return {
        status: diff >= 5 ? "supported" : "inconclusive",
        conclusion: `候选机会分区间 ${Math.min(...scores).toFixed(1)}–${Math.max(...scores).toFixed(1)}（差 ${diff.toFixed(1)} 分）。${diff >= 5 ? "存在可区分差异。" : "差异很小，排名不具备强区分度。"}`,
        confidence: diff >= 10 ? "medium" : "low",
        supportingEvidenceIds: [...ev("analyze_opportunities"), ...ev("search_candidate_areas")],
        opposingEvidenceIds: [],
        unresolved: diff < 5 ? ["候选同质化，排名不稳定"] : [],
      };
    }
    case "H7": {
      if (candidates.length === 0) {
        return { status: "inconclusive", conclusion: "没有候选，无法判断推荐是否依赖未验证假设。", confidence: "low", supportingEvidenceIds: [], opposingEvidenceIds: [], unresolved: ["无候选"] };
      }
      const ids = [...ev("compare_candidate_areas"), ...ev("get_candidate_risks")];
      const qualityLow = quality?.level === "low";
      return {
        status: "inconclusive",
        conclusion:
          `推荐建立在空间代理指标上${qualityLow ? "，且需求代表性为 low" : ""}；` +
          "车流、订单、建设与运营成本、车位产权等关键假设均未验证，不能视为投资结论。",
        confidence: qualityLow ? "high" : "medium",
        supportingEvidenceIds: [],
        opposingEvidenceIds: ids,
        unresolved: ["真实车流/订单", "枪数/功率/价格/利用率", "车位产权、电容与消防", "建设与运营成本"],
      };
    }
    default:
      return { status: "inconclusive", conclusion: "未知假设。", confidence: "low", supportingEvidenceIds: [], opposingEvidenceIds: [], unresolved: [] };
  }
}

/**
 * V2.10 Phase 0.1：把新证据的归因写成显式关系。
 *
 * 只使用服务端 evaluateHypothesis 的结果判定 supporting/opposing；任务声明的模型假设如果
 * 没有可执行规则，只能记录 not_used，绝不因为“任务声明了它”就把工具输出归入该假设。
 */
async function attributeTaskEvidence(opts: {
  taskId: string;
  strategyTaskId: string;
  strategyPlanId: string;
  cityAdcode: string;
  ctx: ToolContext;
  toolEvidence: Map<string, string[]>;
  evidenceIds: string[];
  declaredHypothesisCode?: string | null;
}): Promise<void> {
  if (opts.evidenceIds.length === 0) return;
  const hypotheses = await prisma.investigationHypothesis.findMany({
    where: { taskId: opts.taskId, planId: opts.strategyPlanId },
    select: { id: true, code: true },
    orderBy: { code: "asc" },
  });
  const byCode = new Map(hypotheses.map((h) => [h.code, h]));
  const evaluations: HypothesisEvaluationSnapshot[] = [];
  for (const code of ruleHypothesisCodes()) {
    const hypothesis = byCode.get(code);
    if (!hypothesis) continue;
    const evaluation = evaluateHypothesis(code, opts.ctx, opts.toolEvidence);
    evaluations.push({
      hypothesisId: hypothesis.id,
      code,
      status: evaluation.status,
      conclusion: evaluation.conclusion,
      supportingEvidenceIds: evaluation.supportingEvidenceIds,
      opposingEvidenceIds: evaluation.opposingEvidenceIds,
      hasRule: true,
    });
  }
  const declared = opts.declaredHypothesisCode?.trim() || null;
  if (declared && !evaluations.some((e) => e.code === declared)) {
    const hypothesis = byCode.get(declared);
    if (hypothesis) {
      evaluations.push({
        hypothesisId: hypothesis.id,
        code: declared,
        status: "inconclusive",
        conclusion: `模型声明假设 ${declared} 没有服务端可执行判定规则。`,
        supportingEvidenceIds: [],
        opposingEvidenceIds: [],
        hasRule: false,
      });
    }
  }

  for (const evidenceId of [...new Set(opts.evidenceIds)]) {
    const relations = deriveEvidenceRelations({
      evidenceId,
      evaluations,
      declaredHypothesisCode: declared,
    });
    try {
      await writeEvidenceAttribution({
        evidenceId,
        taskId: opts.taskId,
        strategyPlanId: opts.strategyPlanId,
        strategyTaskId: opts.strategyTaskId,
        cityAdcode: opts.cityAdcode,
        relations,
        fallbackReason: declared
          ? `证据与声明假设 ${declared} 的关系无法由服务端规则确认`
          : "证据没有匹配到任何服务端可验证假设",
      });
    } catch (error) {
      // 归因失败不能静默留下 pending；保留可审计状态，任务仍继续但完整性检查会报 partial/unattributable。
      logger.warn("strategy_evidence_attribution_failed", {
        taskId: opts.taskId,
        evidenceId,
        message: error instanceof Error ? error.message : String(error),
      });
      await markEvidenceUnattributable(
        evidenceId,
        `证据归因写入失败：${error instanceof Error ? error.message : String(error)}`,
      ).catch((e) => logger.warn("strategy_evidence_attribution_mark_failed", { evidenceId, err: e }));
    }
  }
}


/** 逐候选反向质疑：只使用真实指标，不补造运营数据。 */
export function assessCandidateRisks(
  ctx: ToolContext,
  evidenceByKind: Map<string, string[]>,
): RiskAssessment {
  const quality = ctx.artifacts.quality;
  const competition = ctx.artifacts.competition?.result as { overlapRatio: number } | undefined;
  const candidates = ctx.artifacts.candidates ?? [];
  const qualityEv = evidenceByKind.get("data_quality") ?? [];
  const competitionEv = evidenceByKind.get("spatial_competition") ?? [];
  const opportunityEv = evidenceByKind.get("spatial_opportunity") ?? [];

  const rows: CandidateRiskAssessment[] = candidates.map((c) => {
    const nearest = c.metrics.nearestFacilityM === null ? null : Number(c.metrics.nearestFacilityM);
    const within = Number(c.metrics.facilityWithinRadius ?? 0);
    const risks: RiskItem[] = [];
    if (!quality) {
      risks.push({ code: "data_sufficiency", label: "数据充分性未知", severity: "high", detail: "未取得数据质量评估，无法判断样本是否足够", evidenceIds: [] });
    } else if (quality.level !== "high") {
      risks.push({
        code: "spatial_representativeness",
        label: "需求代表性不足",
        severity: quality.level === "low" ? "high" : "medium",
        detail: `需求代表性 ${quality.level}（500m 占用 ${(quality.occupancy500m * 100).toFixed(1)}%、头部集中 ${(quality.topGridShare * 100).toFixed(0)}%），POI 密度可能高估局部需求`,
        evidenceIds: qualityEv,
      });
    }
    if (quality && quality.topGridShare > 0.6) {
      risks.push({
        code: "poi_concentration",
        label: "POI 局部集中/重复",
        severity: "high",
        detail: `前 5% 格网集中了 ${(quality.topGridShare * 100).toFixed(0)}% 的需求 POI，存在局部集中或重复采集风险`,
        evidenceIds: qualityEv,
      });
    }
    if (nearest !== null && nearest < 300) {
      risks.push({
        code: "existing_coverage",
        label: "现有设施近距离覆盖",
        severity: "high",
        detail: `最近充电站仅 ${nearest}m，增量空间可能被现有站点覆盖`,
        evidenceIds: [...competitionEv, ...opportunityEv],
      });
    }
    if (within >= 8) {
      risks.push({
        code: "competition",
        label: "服务半径内竞争密集",
        severity: "high",
        detail: `服务半径内已有 ${within} 个充电站，需核查枪数、功率与利用率后再判断`,
        evidenceIds: [...competitionEv, ...opportunityEv],
      });
    } else if (within >= 4) {
      risks.push({
        code: "competition",
        label: "存在一定竞争",
        severity: "medium",
        detail: `服务半径内 ${within} 个充电站，需比较服务能力`,
        evidenceIds: [...competitionEv, ...opportunityEv],
      });
    }
    if (competition && competition.overlapRatio >= 0.5) {
      risks.push({
        code: "coverage_overlap",
        label: "全域重叠覆盖高",
        severity: "medium",
        detail: `竞争分析重叠覆盖率 ${(competition.overlapRatio * 100).toFixed(0)}%，新增站点可能重复覆盖`,
        evidenceIds: competitionEv,
      });
    }
    if (c.districtBasis && c.districtBasis !== "exact") {
      risks.push({
        code: "boundary",
        label: "区县归属为近似值",
        severity: "low",
        detail: `区县归属依据：${c.districtBasis}，边界需以权威边界复核`,
        evidenceIds: [],
      });
    }
    risks.push({
      code: "missing_key_data",
      label: "关键经营数据缺失",
      severity: "high",
      detail: "未接入车流、充电订单、枪数/功率/价格、建设与运营成本，无法测算收益或回本周期",
      evidenceIds: [],
    });
    if (quality && quality.level === "low") {
      risks.push({
        code: "unverified_assumption",
        label: "推荐依赖未验证假设",
        severity: "high",
        detail: "结论依赖「POI 密度≈真实需求」的未验证假设",
        evidenceIds: qualityEv,
      });
    }

    const strengths: string[] = [];
    if (Number(c.metrics.demandScore) >= 70) strengths.push(`需求代理指数 ${Math.round(Number(c.metrics.demandScore))}（类别加权 POI 密度）`);
    if (Number(c.metrics.supplyGapScore) >= 60) strengths.push(`供给缺口分 ${Math.round(Number(c.metrics.supplyGapScore))}（最近站距离较远）`);
    if (Number(c.metrics.competitionScore) >= 60) strengths.push(`竞争分 ${Math.round(Number(c.metrics.competitionScore))}（周边站点较少）`);

    const weaknesses: string[] = [];
    if (c.grade === "C" || c.score < 50) weaknesses.push("机会评分偏低，空间条件一般");
    if (within >= 8) weaknesses.push("半径内现有站点偏多");

    const notRecommendedReasons: string[] = [];
    if (c.score < 50) notRecommendedReasons.push("机会评分低于 50，现有证据不足以支持进入");
    if (quality?.level === "low" && nearest !== null && nearest < 300) notRecommendedReasons.push("数据代表性低且被现有站点近距离覆盖");

    const unverified = [
      "真实车流量与充电订单量",
      "周边场站枪数、功率、价格与利用率",
      "车位产权/租期、电容与消防条件",
      "建设与运营成本、补贴政策",
    ];

    return {
      candidateId: c.candidateId ?? `rank-${c.rank}`,
      rank: c.rank,
      name: c.name,
      strengths,
      weaknesses,
      risks,
      counterEvidence: risks.filter((r) => r.severity === "high").map((r) => `${r.label}：${r.detail}`),
      unverified,
      notRecommendedReasons,
    };
  });

  const overallRisks: RiskItem[] = [];
  if (!quality) {
    overallRisks.push({ code: "data_sufficiency", label: "缺少数据质量评估", severity: "high", detail: "无法判断数据是否足以支撑推荐", evidenceIds: [] });
  } else if (!quality.sufficient) {
    overallRisks.push({ code: "data_sufficiency", label: "城市数据不足", severity: "high", detail: "设施或需求样本未达最低门槛，禁止推荐", evidenceIds: qualityEv });
  }
  if (candidates.length === 0) {
    overallRisks.push({ code: "no_candidate", label: "没有候选区域", severity: "high", detail: "现有约束下没有可评估候选，不能给出推荐", evidenceIds: [] });
  }
  overallRisks.push({
    code: "missing_operating_data",
    label: "缺少经营数据",
    severity: "high",
    detail: "未获取车流、订单、电价、建设与运营成本，任何收益/回本测算都不可信",
    evidenceIds: [],
  });

  return {
    candidates: rows,
    overallRisks,
    counterQuestions: [
      "候选区域的需求是否只是 POI 采集偏置造成的？",
      "半径内已有站点是否已经覆盖了这部分需求？",
      "如果车流/订单只有当前估计的一半，结论会反转吗？",
      "候选区县归属与空间边界是否被误判？",
      "还有哪些替代区域没有被纳入比较？",
    ],
    unverified: [
      "真实车流/订单",
      "枪数/功率/价格/利用率",
      "车位产权/电容/消防",
      "建设与运营成本",
    ],
    dataGaps: quality
      ? [`需求 POI 代表性 ${quality.level}`, `缓存检索中心 ${quality.cacheQueryCenters} 个`, "未接入运营数据"]
      : ["未取得数据质量评估", "未接入运营数据"],
    generatedAt: new Date().toISOString(),
  };
}

/** 服务端决策：不把机会评分包装成收益；数据不足时强制拒绝推荐。 */
export function decideFromEvidence(opts: {
  candidates: CandidateDraft[];
  trust: AgentTrust;
  quality: DataQualityAssessment | null;
  hypotheses: Array<{ code: string; status: string }>;
  dataInsufficient: boolean;
  haltedReason?: string | null;
}): StrategyDecisionResult {
  const { candidates, trust, quality } = opts;
  const h1 = opts.hypotheses.find((h) => h.code === "H1");
  const baseEvidenceNote = "机会评分为空间代理指标，不代表收益或回本周期";
  const usageFor = (
    code: string,
    usageType: DecisionHypothesisUsage["usageType"],
    rationale: string,
  ): DecisionHypothesisUsage[] => {
    const h = opts.hypotheses.find((x) => x.code === code);
    return h ? [{ code, usageType, rationale }] : [];
  };

  if (opts.dataInsufficient || (h1 && h1.status === "rejected")) {
    return {
      decisionType: "insufficient_data",
      recommendedCandidateId: null,
      rationale:
        "现有数据不足以形成可靠的投资判断：城市数据未达到最低分析门槛，系统已停止候选筛选与推荐。" +
        "请先补充该城市充电设施与需求 POI 数据（或切换到已完成数据集的城市），再重新发起调查。",
      conditions: [],
      nextActions: ["在城市数据中心完成该城市数据采集", "补充后重新发起调查", "如已有线下数据，可导入后再评估"],
      confidence: "high",
      evidenceIds: [],
      hypothesisUsage: [
        ...usageFor(
          "H1",
          h1?.status === "rejected" ? "opposes_decision" : "not_adopted",
          h1?.status === "rejected"
            ? "H1 被否定，直接触发数据不足结论"
            : "数据不足标记直接触发决策，H1 未被服务端作为采用依据",
        ),
      ],
    };
  }

  if (candidates.length === 0) {
    return {
      decisionType: "not_recommended",
      recommendedCandidateId: null,
      rationale:
        `数据可分析，但在现有约束下没有满足条件的机会区域${opts.haltedReason ? `（${opts.haltedReason}）` : ""}。` +
        "系统未生成虚假候选，也不建议在缺少可评估区域时推进。",
      conditions: [],
      nextActions: ["放宽预算/数量/区县约束后重试", "复核需求类别是否过窄", "补充数据后重新评估"],
      confidence: "medium",
      evidenceIds: [],
      hypothesisUsage: [
        ...usageFor(
          "H1",
          h1?.status === "supported" ? "supports_decision" : "inconclusive",
          h1?.status === "supported"
            ? "H1 成立，确认数据可分析但约束下无候选"
            : "H1 状态不足以支撑推荐，决策仅能给出不推荐",
        ),
      ],
    };
  }

  const top = [...candidates].sort((a, b) => b.score - a.score)[0]!;
  const topRow = candidates.find((c) => c.rank === top.rank)!;
  const lowRepresentativeness = quality?.level === "low";
  const h2 = opts.hypotheses.find((h) => h.code === "H2");
  const h6 = opts.hypotheses.find((h) => h.code === "H6");
  const invLevel = trust.investment.level;

  const conditions = [
    "补充目标区域车流与充电订单数据，验证需求真实性",
    "核查周边场站枪数、功率、价格与利用率",
    "现场核实车位产权/租期、电容与消防条件",
    "获取建设与运营成本，完成投资测算",
  ];
  const nextActions = [
    `对 #${topRow.rank} ${topRow.name} 做现场踏勘`,
    "向物业/业主确认进场与分成方案",
    "核实区域控规、充电设施规划与补贴政策",
  ];

  if (invLevel === "low" || lowRepresentativeness || h2?.status === "rejected" || topRow.score < 50) {
    return {
      decisionType: "further_investigation",
      recommendedCandidateId: null,
      rationale:
        `当前证据不足以支持推荐：#${topRow.rank} ${topRow.name} 机会分 ${topRow.score}，` +
        `投资决策可信度 ${invLevel}${lowRepresentativeness ? "（需求代表性 low）" : ""}` +
        `${h2?.status === "rejected" ? "，且需求 POI 存在明显空间偏置" : ""}。` +
        `该结果只能作为调查线索：${baseEvidenceNote}。`,
      conditions,
      nextActions: [
        ...nextActions,
        "补齐代表性不足区域的需求样本后再比较",
      ],
      confidence: "medium",
      evidenceIds: [],
      hypothesisUsage: [
        ...usageFor(
          "H1",
          h1?.status === "supported" ? "supports_decision" : "inconclusive",
          "H1 决定数据是否可分析",
        ),
        ...usageFor(
          "H2",
          h2?.status === "rejected"
            ? "opposes_decision"
            : lowRepresentativeness
              ? "risk_constraint"
              : "not_adopted",
          h2?.status === "rejected"
            ? "H2 被否定（需求空间偏置），触发进一步调查而不是推荐"
            : lowRepresentativeness
              ? "需求代表性为 low，作为风险约束降低决策强度"
              : "H2 未进入本次进一步调查的触发条件",
        ),
        ...usageFor(
          "H6",
          h6?.status === "rejected" && invLevel === "high" && topRow.score >= 60
            ? "opposes_decision"
            : "not_adopted",
          h6?.status === "rejected" && invLevel === "high" && topRow.score >= 60
            ? "H6 被否定，阻断高可信度推荐分支"
            : "H6 未进入进一步调查的触发条件",
        ),
      ],
    };
  }

  if (invLevel === "high" && h6?.status === "supported" && topRow.score >= 60) {
    return {
      decisionType: "recommended",
      recommendedCandidateId: topRow.candidateId ?? null,
      rationale:
        `现有证据支持优先考察 #${topRow.rank} ${topRow.name}：机会分 ${topRow.score}（${topRow.grade} 级），` +
        `需求 ${Math.round(Number(topRow.metrics.demandScore))}、缺口 ${Math.round(Number(topRow.metrics.supplyGapScore))}、` +
        `竞争 ${Math.round(Number(topRow.metrics.competitionScore))}；数据可信度 ${trust.data.level}。` +
        `推荐仅表示值得进一步考察，${baseEvidenceNote}。`,
      conditions,
      nextActions,
      confidence: "medium",
      evidenceIds: [],
      hypothesisUsage: [
        ...usageFor("H1", "supports_decision", "H1 成立，数据足以支撑推荐"),
        ...usageFor("H2", "supports_decision", "H2 未否定，需求代表性满足推荐分支"),
        ...usageFor("H6", "supports_decision", "H6 成立且投资可信度为 high，进入推荐分支"),
      ],
    };
  }

  return {
    decisionType: "conditional",
    recommendedCandidateId: topRow.candidateId ?? null,
    rationale:
      `在满足前置条件后可以考虑 #${topRow.rank} ${topRow.name}（机会分 ${topRow.score}，${topRow.grade} 级）：` +
      `数据可信度 ${trust.data.level}、投资决策可信度 ${invLevel}。` +
      `未完成实地与经营数据核验前，不应把它当作投资决策。`,
    conditions,
    nextActions,
    confidence: "medium",
    evidenceIds: [],
    hypothesisUsage: [
      ...usageFor("H1", "supports_decision", "H1 成立，数据足以进入候选比较"),
      ...usageFor(
        "H2",
        h2?.status === "rejected" ? "opposes_decision" : "supports_decision",
        h2?.status === "rejected" ? "H2 被否定，仅保留为条件式方案" : "H2 未否定，需求代表性可接受",
      ),
      ...usageFor(
        "H6",
        h6?.status === "rejected" ? "opposes_decision" : "not_adopted",
        h6?.status === "rejected"
          ? "H6 被否定，阻断推荐分支，降级为条件式"
          : "H6 未达到高可信度推荐分支，保留为条件式",
      ),
    ],
  };
}

/** 证据归属校验：统一由 strategy-evidence 实现（模型建议与规则共用）。 */
export { validateEvidenceIds } from "@/services/strategy-evidence";

/** 任务级执行入口（由 executor 在无可用模型时调用）。 */
export async function runStrategyTask(taskId: string, deps: { advisorChat?: AdvisorRuntime["chat"] } = {}): Promise<void> {
  const task = await prisma.agentTask.findUnique({ where: { id: taskId } });
  if (!task) throw Errors.notFound("智能体任务");
  if (task.status === "cancelled") return;

  const city = await requireCity(task.cityAdcode).catch(() => null);
  if (!city) {
    await prisma.agentTask.update({
      where: { id: taskId },
      data: { status: "failed", error: "城市不存在或未启用，任务无法执行", finishedAt: new Date() },
    });
    return;
  }

  const requirement = task.requirement as unknown as AgentRequirement;
  const budget = parseBudget(task.budget);
  const startedAt = new Date();

  // 并发保护：原子抢占运行权，避免重复执行写重复候选/决策；旧协程由 startedAt 代次校验退出
  const claim = await prisma.agentTask.updateMany({
    where: { id: taskId, status: { in: ["queued", "failed", "cancelled"] } },
    data: { status: "running", startedAt },
  });
  if (claim.count === 0) {
    throw Errors.invalid(`任务当前状态不允许重复启动策略引擎（${task.status}）`);
  }
  const deadline = startedAt.getTime() + budget.maxMinutes * 60 * 1000;
  const ctx: ToolContext = { taskId, cityAdcode: task.cityAdcode, cityName: city.name, requirement, artifacts: {} };
  const toolEvidence = new Map<string, string[]>();
  const evidenceByKind = new Map<string, string[]>();
  let toolCalls = 0;
  let modelCalls = 0;
  let haltedReason: string | null = null;

  // 重试：优先从安全检查点续跑。已完成任务及其真实证据保留；仅重置未完成任务。
  // 若没有可复用的完整任务，才清理旧策略（级联任务/假设/调整），避免历史记录混入新结论。
  const existingPlan = await prisma.strategyPlan.findUnique({
    where: { taskId },
    include: { tasks: { select: { strategyId: true, status: true } } },
  });
  const completedCheckpoint = existingPlan?.tasks.filter((t) => t.status === "completed" && !["S9", "S10"].includes(t.strategyId)).length ?? 0;
  const resumable = Boolean(
    existingPlan &&
      existingPlan.driver === "deterministic" &&
      completedCheckpoint > 0 &&
      existingPlan.tasks.some((t) => ["pending", "running", "failed", "blocked"].includes(t.status)),
  );
  if (existingPlan && !resumable) {
    await prisma.strategyPlan.delete({ where: { id: existingPlan.id } });
  }

  const { seeds, hypotheses } = buildSeeds(requirement);
  const plan = resumable
    ? existingPlan!
    : await prisma.strategyPlan.create({
        data: {
          taskId,
          investigationId: task.investigationId,
          cityAdcode: task.cityAdcode,
          goal: `在${city.name}评估${requirement.categories.length > 0 ? requirement.categories.join("/") : "充电设施"}投资机会，并给出可追溯的决策建议`,
          scope: {
            cityAdcode: task.cityAdcode,
            cityName: city.name,
            districts: requirement.districts,
            radiusM: requirement.radiusM,
            gridM: requirement.gridM,
            categories: requirement.categories,
          } as unknown as object,
          constraints: {
            budgetWan: requirement.budgetWan,
            targetCount: requirement.targetCount,
            facilityType: requirement.facilityType,
            notes: requirement.notes,
            // 参赛版阶段一：记录本次调查实际使用的规则版本（只登记，不改 Prompt）
            rules: rulesForTask("strategy_investigation"),
          } as unknown as object,
          focus: [
            "数据是否足以支撑推荐",
            "需求 POI 的空间代表性",
            "供给缺口是否真实",
            "竞争结构是否可进入",
            "盲区是否由数据缺失造成",
            "候选之间是否存在可区分差异",
          ] as unknown as object,
          stopConditions: [
            "数据不足（H1 被否定）→ 停止候选筛选与推荐",
            `工具调用超过 ${budget.maxToolCalls} 次`,
            `总时长超过 ${budget.maxMinutes} 分钟`,
            "用户取消任务",
          ] as unknown as object,
          expectedOutputs: [
            "策略任务清单与执行状态",
            "假设验证结论（支持/否定/证据不足）",
            "动态调整记录",
            "结构化风险研判",
            "证据驱动的决策建议",
          ] as unknown as object,
          status: "active",
          maxRounds: budget.maxRounds,
          maxToolCalls: budget.maxToolCalls,
          timeBudgetMs: budget.maxMinutes * 60 * 1000,
          source: "deterministic",
          driver: "deterministic",
          modelConfigId: task.modelConfigId ?? null,
          maxStrategyCalls: 1,
          maxHypothesisCalls: 1,
          maxAdjustmentCalls: 2,
          modelTimeoutMs: Math.min(45000, Math.max(10000, budget.maxMinutes * 60 * 1000 - 30000)),
          startedAt,
        },
      });

  if (resumable) {
    const existingConstraints = (existingPlan!.constraints as Record<string, unknown> | null) ?? {};
    await prisma.strategyPlan.update({
      where: { id: plan.id },
      data: {
        status: "active",
        blockedReason: null,
        finishedAt: null,
        startedAt,
        summary: null,
        // 续跑也补齐规则版本：缺失时写入当前实际生效版本，已有则保留首次记录（不覆盖历史）
        ...(existingConstraints.rules ? {} : { constraints: { ...existingConstraints, rules: rulesForTask("strategy_investigation") } as unknown as object }),
      },
    });
    await prisma.strategyTask.updateMany({
      where: { planId: plan.id, status: { in: ["running", "failed", "blocked"] } },
      data: { status: "pending", startedAt: null, finishedAt: null, error: null, summary: null },
    });
    // 若上次在决策/报告阶段失败，重新执行风险与决策，保证只有一份最终决策。
    await prisma.strategyTask.updateMany({
      where: { planId: plan.id, strategyId: { in: ["S9", "S10"] }, status: "completed" },
      data: { status: "pending", startedAt: null, finishedAt: null, error: null, summary: null },
    });
  } else {
    const orderBase = new Map(seeds.map((s, i) => [s.strategyId, i + 1]));
    await prisma.strategyTask.createMany({
      data: seeds.map((s) => ({
        planId: plan.id,
        taskId,
        strategyId: s.strategyId,
        taskType: s.taskType ?? "investigation",
        title: s.title,
        objective: s.objective,
        hypothesisCode: s.hypothesisCode,
        requiredTools: s.requiredTools as unknown as object,
        dependencies: s.dependencies as unknown as object,
        priority: s.priority,
        successCriteria: s.successCriteria as unknown as object,
        stopConditions: s.stopConditions as unknown as object,
        orderIndex: orderBase.get(s.strategyId)!,
      })),
    });
    await prisma.investigationHypothesis.createMany({
      data: hypotheses.map((h) => ({
        planId: plan.id,
        taskId,
        code: h.code,
        statement: h.statement,
        source: h.source,
        verificationCriteria: h.criteria as unknown as object,
        toolsPlanned: h.tools as unknown as object,
      })),
    });
  }

  await prisma.agentTask.update({
    where: { id: taskId },
    data: {
      status: "running",
      startedAt,
      mode: "strategy",
      modelName: null,
      modelError: null,
      error: null,
      progress: 0,
      summary: null,
      reportId: null,
      trust: Prisma.JsonNull,
      toolCallCount: toolCalls,
      modelCalls: 0,
    },
  });
  await syncTaskPlan(taskId, plan.id);

  const planCtx = { id: plan.id, taskId, round: resumable ? plan.round : 0 };
  let risk: RiskAssessment | null = null;
  let decision: StrategyDecisionResult | null = null;
  const advisorEvidence: Array<{ id: string; kind: string; label: string; summary: string }> = [];
  const failedTools: Array<{ tool: string; error: string }> = [];

  // 检查点水合：复用已完成任务的证据、候选与计数，避免重复工具调用和“失忆式”重跑。
  const resumeToolEvidence = new Map<string, { ids: string[]; summary: string }>();
  if (resumable) {
    const checkpointCalls = await prisma.agentToolCall.findMany({ where: { taskId }, orderBy: { createdAt: "asc" } });
    toolCalls = checkpointCalls.length;
    const callById = new Map(checkpointCalls.map((c) => [c.id, c]));
    for (const c of checkpointCalls) {
      if (c.status === "error" || c.status === "failed") failedTools.push({ tool: c.tool, error: c.errorMessage ?? "工具失败" });
    }
    const checkpointEvidence = await prisma.agentEvidence.findMany({ where: { taskId }, orderBy: { createdAt: "asc" } });
    for (const e of checkpointEvidence) {
      const call = e.toolCallId ? callById.get(e.toolCallId) : null;
      if (call?.tool) toolEvidence.set(call.tool, [...(toolEvidence.get(call.tool) ?? []), e.id]);
      evidenceByKind.set(e.kind, [...(evidenceByKind.get(e.kind) ?? []), e.id]);
      advisorEvidence.push({ id: e.id, kind: e.kind, label: e.label, summary: (call?.resultSummary ?? e.label).slice(0, 600) });
      if (call?.status === "ok") {
        const key = `${call.stepIndex}:${call.tool}`;
        const entry = resumeToolEvidence.get(key) ?? { ids: [], summary: call.resultSummary };
        entry.ids.push(e.id);
        entry.summary = call.resultSummary || entry.summary;
        resumeToolEvidence.set(key, entry);
      }
      if (e.kind === "data_quality" && e.summary && typeof e.summary === "object") {
        const summary = e.summary as unknown as DataQualityAssessment & { duplicates?: DuplicateAssessment };
        ctx.artifacts.quality = summary;
        if (summary.duplicates) ctx.artifacts.duplicates = summary.duplicates;
      }
    }
    // 空间分析结果不在证据 JSON 中；从 SpatialAnalysisResult 按 sourceId 水合。
    // 否则已完成 S6（机会评分）后失败重试时，search_candidate_areas 会误报“缺少机会分析结果”。
    const spatialKindMap: Record<string, keyof ToolContext["artifacts"]> = {
      spatial_coverage: "coverage",
      spatial_density: "density",
      spatial_competition: "competition",
      spatial_blindspots: "blindspots",
      spatial_opportunity: "opportunity",
    };
    const spatialEvidence = checkpointEvidence.filter((e) => e.sourceId && spatialKindMap[e.kind]);
    if (spatialEvidence.length > 0) {
      const rows = await prisma.spatialAnalysisResult.findMany({
        where: { id: { in: spatialEvidence.map((e) => e.sourceId!).filter(Boolean) } },
      });
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const e of spatialEvidence) {
        const key = spatialKindMap[e.kind]!;
        if (ctx.artifacts[key]) continue;
        const row = e.sourceId ? byId.get(e.sourceId) : null;
        if (!row) continue;
        const stored = row.result as unknown as Partial<SpatialAnalysisPayload> & { result?: SpatialAnalysisPayload["result"] };
        const payload = {
          id: row.id,
          kind: row.kind as SpatialAnalysisPayload["kind"],
          cityAdcode: row.cityAdcode,
          cityName: stored.cityName ?? city.name,
          params: (stored.params ?? row.params) as SpatialAnalysisPayload["params"],
          algorithmVersion: stored.algorithmVersion ?? row.algorithmVersion,
          dataFingerprint: stored.dataFingerprint ?? row.dataFingerprint,
          dataCompleteness: stored.dataCompleteness ?? row.completeness,
          dataComplete: stored.dataComplete ?? row.completeness >= 0.9,
          poiTotal: stored.poiTotal ?? 0,
          facilityCount: stored.facilityCount ?? 0,
          grid: stored.grid ?? { rows: 0, cols: 0, cellM: requirement.gridM, scopeSource: "estimated" as const },
          result: (stored.result ?? row.result) as SpatialAnalysisPayload["result"],
          cached: true,
          generatedAt: stored.generatedAt ?? row.createdAt.toISOString(),
        } as SpatialAnalysisPayload;
        if (key === "coverage") ctx.artifacts.coverage = payload;
        else if (key === "density") ctx.artifacts.density = payload;
        else if (key === "competition") ctx.artifacts.competition = payload;
        else if (key === "blindspots") ctx.artifacts.blindspots = payload;
        else if (key === "opportunity") ctx.artifacts.opportunity = payload;
      }
    }
    ctx.artifacts.dataset = await getDataset(task.cityAdcode);
    const checkpointCandidates = await prisma.agentCandidate.findMany({ where: { taskId }, orderBy: { rank: "asc" } });
    if (checkpointCandidates.length > 0) {
      ctx.artifacts.candidates = checkpointCandidates.map((c) => ({
        rank: c.rank,
        candidateId: c.id,
        name: c.name,
        districtName: c.districtName,
        districtBasis: c.districtBasis,
        centerLng: c.centerLng,
        centerLat: c.centerLat,
        cellM: c.cellM,
        score: c.score,
        grade: c.grade,
        confidence: c.confidence,
        metrics: (c.metrics ?? {}) as Record<string, number | string | null>,
        coverage: (c.coverage ?? {}) as Record<string, unknown>,
        competition: (c.competition ?? {}) as Record<string, unknown>,
        strengths: (c.strengths ?? []) as string[],
        risks: (c.risks ?? []) as string[],
        investigations: (c.investigations ?? []) as string[],
        evidenceId: c.evidenceId,
        aiJudgement: c.aiJudgement as CandidateDraft["aiJudgement"],
      }));
    }
  }

  // ===== V2.9 Phase 2：AI 策略推理（可选；模型不可用则纯规则） =====
  const modelConfig = task.modelConfigId
    ? await prisma.modelConfig.findUnique({ where: { id: task.modelConfigId } })
    : null;
  const modelAvailable = Boolean(modelConfig?.enabled && modelConfig.protocol === "openai_chat_completions");
  let strategyAdvised = resumable && plan.strategyCalls > 0;
  let hypothesisAdvised = resumable && plan.hypothesisCalls > 0;
  let adjustmentsTried = resumable ? Math.min(2, plan.adjustmentCalls) : 0;
  let lastAdvisedEvidenceCount = resumable ? advisorEvidence.length : 0;
  let challengeReview: Awaited<ReturnType<typeof challengeDecision>>["review"] | null = null;

  const buildAdvisorRuntime = async (): Promise<AdvisorRuntime | null> => {
    if (!modelAvailable || !task.modelConfigId) return null;
    const p = await prisma.strategyPlan.findUnique({ where: { id: plan.id } });
    if (!p) return null;
    const budgetRaw = (task.budget ?? {}) as { maxInputTokens?: number };
    return {
      plan: {
        id: p.id,
        taskId: p.taskId,
        cityAdcode: p.cityAdcode,
        modelConfigId: p.modelConfigId,
        modelTimeoutMs: p.modelTimeoutMs,
        modelInputTokens: p.modelInputTokens,
        maxStrategyCalls: p.maxStrategyCalls,
        maxHypothesisCalls: p.maxHypothesisCalls,
        maxAdjustmentCalls: p.maxAdjustmentCalls,
        maxChallengeCalls: p.maxChallengeCalls,
        strategyCalls: p.strategyCalls,
        hypothesisCalls: p.hypothesisCalls,
        adjustmentCalls: p.adjustmentCalls,
        challengeCalls: p.challengeCalls,
        maxRounds: p.maxRounds,
        round: p.round,
      },
      requirement,
      cityName: city.name,
      quality: ctx.artifacts.quality ?? null,
      dataset: ctx.artifacts.dataset
        ? { completeness: ctx.artifacts.dataset.completeness, recordCount: ctx.artifacts.dataset.recordCount, lastCollectedAt: ctx.artifacts.dataset.lastCollectedAt }
        : null,
      latestEvidence: advisorEvidence.slice(-10),
      failedTools: failedTools.slice(-6),
      inputTokenBudget: Number(budgetRaw.maxInputTokens) || 80000,
      chat: deps.advisorChat,
    };
  };

  try {
    for (let guard = 0; guard < 48; guard += 1) {
      if (await isSuperseded(taskId, startedAt)) return;
      if (Date.now() > deadline) {
        haltedReason = "时间预算耗尽";
        break;
      }

      const tasks = await prisma.strategyTask.findMany({ where: { planId: plan.id }, orderBy: { orderIndex: "asc" } });
      const pending = tasks.filter((t) => t.status === "pending");
      if (pending.length === 0) break;

      const byId = new Map(tasks.map((t) => [t.strategyId, t]));
      const runnable = pending.filter((t) =>
        (t.dependencies as string[]).every((d) => {
          const dep = byId.get(d);
          return !dep || ["completed", "skipped"].includes(dep.status);
        }),
      );
      if (runnable.length === 0) {
        await prisma.strategyTask.updateMany({ where: { planId: plan.id, status: "pending" }, data: { status: "blocked", error: "依赖任务未能完成" } });
        haltedReason = haltedReason ?? "策略依赖无法满足";
        break;
      }
      runnable.sort((a, b) => b.priority - a.priority || a.orderIndex - b.orderIndex);
      const current = runnable[0]!;

      // 数据不足：S1 之后立即短路，剩余空间调查全部跳过（不允许"带着不足数据继续算"）
      if (current.strategyId !== "S1" && !["S9", "S10"].includes(current.strategyId)) {
        const h1 = await prisma.investigationHypothesis.findUnique({ where: { taskId_code: { taskId, code: "H1" } } });
        if (h1?.status === "rejected") {
          await prisma.strategyTask.updateMany({
            where: { planId: plan.id, strategyId: { notIn: ["S1", "S9", "S10"] }, status: "pending" },
            data: { status: "skipped", summary: "数据不足，停止空间调查" },
          });
          haltedReason = "数据不足，已停止候选筛选与推荐";
          await prisma.strategyPlan.update({ where: { id: plan.id }, data: { status: "blocked", blockedReason: haltedReason } });
          await syncTaskPlan(taskId, plan.id);
          continue;
        }
      }

      if (current.strategyId === "S9") {
        await prisma.strategyTask.update({ where: { id: current.id }, data: { status: "running", startedAt: new Date() } });
        risk = assessCandidateRisks(ctx, evidenceByKind);
        // AI 反向策略复核（可选）：挑战必须引用真实证据，否则整条被拒
        if (modelAvailable) {
          try {
            const rt = await buildAdvisorRuntime();
            if (rt) {
              const challenged = await challengeDecision(rt);
              if (challenged.status === "accepted" && challenged.review) {
                challengeReview = challenged.review;
                logger.info("ai_challenge_review", { taskId, items: challenged.review.items.length, high: challenged.review.highSeverityCount, rejected: challenged.review.rejected.length });
              }
            }
          } catch (e) {
            logger.warn("ai_challenge_failed", { taskId, message: errorMessage(e) });
          }
        }
        const summary = `风险研判完成：${risk.candidates.length} 个候选，${risk.overallRisks.length} 项整体风险，${risk.counterQuestions.length} 条反向质疑${
          challengeReview ? `；AI 反向复核 ${challengeReview.items.length} 条（高风险 ${challengeReview.highSeverityCount}）` : ""
        }`;
        await prisma.strategyTask.update({
          where: { id: current.id },
          data: { status: "completed", finishedAt: new Date(), summary, evidenceIds: (evidenceByKind.get("data_quality") ?? []) as unknown as object },
        });
        await syncTaskPlan(taskId, plan.id);
        continue;
      }

      if (current.strategyId === "S10") {
        await prisma.strategyTask.update({ where: { id: current.id }, data: { status: "running", startedAt: new Date() } });
        const hypothesesNow = await prisma.investigationHypothesis.findMany({ where: { planId: plan.id }, select: { code: true, status: true } });
        const drafts = ctx.artifacts.candidates ?? [];
        const quality = ctx.artifacts.quality ?? null;
        const trust = computeTrust({
          quality,
          datasetCompleteness: ctx.artifacts.dataset?.completeness ?? 0,
          datasetUpdatedAt: ctx.artifacts.dataset?.lastCollectedAt ?? null,
          evidenceCount: [...toolEvidence.values()].flat().length,
          spatialEvidenceCount: (evidenceByKind.get("spatial_coverage")?.length ?? 0) + (evidenceByKind.get("spatial_density")?.length ?? 0) + (evidenceByKind.get("spatial_competition")?.length ?? 0),
          candidateCount: drafts.length,
          modelJudgementComplete: false,
          mode: "strategy",
        });
        const riskNow = risk ?? assessCandidateRisks(ctx, evidenceByKind);
        decision = decideFromEvidence({
          candidates: drafts,
          trust,
          quality,
          hypotheses: hypothesesNow,
          dataInsufficient: quality ? !quality.sufficient : true,
          haltedReason,
        });

        // AI 反向复核只解释风险，不伪造事实；高严重度有效挑战可下调决策类型（服务端规则）
        if (challengeReview) {
          if (challengeReview.items.length > 0) {
            decision = {
              ...decision,
              rationale: `${decision.rationale}\n\nAI 反向复核：${challengeReview.items.map((c) => c.challenge).slice(0, 3).join("；")}`,
            };
          }
          if (challengeReview.highSeverityCount > 0) {
            if (decision.decisionType === "recommended") {
              decision = { ...decision, decisionType: "conditional", recommendedCandidateId: decision.recommendedCandidateId ?? null };
            } else if (decision.decisionType === "conditional") {
              decision = { ...decision, decisionType: "further_investigation", recommendedCandidateId: null };
            }
          }
        }

        // 证据：把决策关联到真实证据（服务端校验归属）
        const candidateEvidence = (evidenceByKind.get("candidates") ?? []);
        const qualityEvidence = evidenceByKind.get("data_quality") ?? [];
        const decisionEvidence = [...qualityEvidence, ...candidateEvidence];
        const { valid, rejected } = await validateEvidenceIds(taskId, task.cityAdcode, decisionEvidence);
        if (rejected.length > 0) {
          logger.warn("strategy_evidence_rejected", { taskId, rejected });
        }
        const recommendedRow = decision.recommendedCandidateId
          ? await prisma.agentCandidate.findFirst({ where: { taskId, id: decision.recommendedCandidateId }, select: { id: true } })
          : null;
        const recommendedCandidateId = recommendedRow?.id ?? null;
        if (!decision) throw Errors.invalid("策略决策为空，无法写入决策记录");
        const finalDecision = decision;
        const finalRisk = riskNow;

        await prisma.$transaction(async (tx) => {
          const decisionRow = await upsertDecisionGuarded(
            tx,
            taskId,
            {
              taskId,
              recommendedCandidateId,
              rationale: finalDecision.rationale,
              uncertainty: [...finalRisk.unverified, ...finalRisk.overallRisks.map((r) => `${r.label}：${r.detail}`)] as unknown as object,
              evidenceIds: valid as unknown as object,
              counterQuestions: finalRisk.counterQuestions as unknown as object,
              confidence: finalDecision.confidence,
              decisionType: finalDecision.decisionType,
              conditions: finalDecision.conditions as unknown as object,
              riskAssessment: finalRisk as unknown as object,
              nextActions: finalDecision.nextActions as unknown as object,
              strategyPlanId: plan.id,
              challengeReview: (challengeReview ?? Prisma.JsonNull) as unknown as object,
            },
            {
              recommendedCandidateId,
              rationale: finalDecision.rationale,
              uncertainty: [...finalRisk.unverified, ...finalRisk.overallRisks.map((r) => `${r.label}：${r.detail}`)] as unknown as object,
              evidenceIds: valid as unknown as object,
              counterQuestions: finalRisk.counterQuestions as unknown as object,
              confidence: finalDecision.confidence,
              decisionType: finalDecision.decisionType,
              conditions: finalDecision.conditions as unknown as object,
              riskAssessment: finalRisk as unknown as object,
              nextActions: finalDecision.nextActions as unknown as object,
              strategyPlanId: plan.id,
              challengeReview: (challengeReview ?? Prisma.JsonNull) as unknown as object,
            },
            "decision_updated",
          );
          await replaceDecisionHypotheses(
            {
              decisionId: decisionRow.id,
              taskId,
              strategyPlanId: plan.id,
              cityAdcode: task.cityAdcode,
              usageHints: finalDecision.hypothesisUsage ?? [],
            },
            tx,
          );
        });

        const summary = `决策类型：${decision.decisionType}；可信度 ${decision.confidence}；证据 ${valid.length} 条`;
        await prisma.strategyTask.update({
          where: { id: current.id },
          data: { status: "completed", finishedAt: new Date(), summary, evidenceIds: valid as unknown as object },
        });
        await syncTaskPlan(taskId, plan.id);
        continue;
      }

      // 正常策略任务：真实工具执行
      await prisma.strategyTask.update({
        where: { id: current.id },
        data: { status: "running", startedAt: new Date(), round: planCtx.round },
      });
      await syncTaskPlan(taskId, plan.id);

      const tools = current.requiredTools as ToolName[];
      const evIds: string[] = [];
      const summaries: string[] = [];
      let failed = 0;

      for (const tool of tools) {
        if (toolCalls >= budget.maxToolCalls) throw new BudgetExhaustedError(`工具调用预算耗尽（>${budget.maxToolCalls} 次），已停止继续调查`);
        // 检查点已有同一任务步骤/工具的成功证据：直接复用，不重复执行、不重复写证据。
        const reused = resumeToolEvidence.get(`${current.orderIndex}:${tool}`);
        if (reused && reused.ids.length > 0) {
          evIds.push(...reused.ids);
          summaries.push(reused.summary.slice(0, 500) || `${tool}：复用检查点证据`);
          continue;
        }
        const args = toolArgs(current.strategyId, requirement, ctx);
        const callRow = await prisma.agentToolCall.create({
          data: {
            taskId,
            strategyTaskId: current.id,
            stepIndex: current.orderIndex,
            source: "strategy",
            round: planCtx.round,
            tool,
            args: args as unknown as object,
            cityKey: task.cityAdcode,
            status: "ok",
            resultSummary: "",
            evidence: {} as unknown as object,
            sources: [] as unknown as object,
            durationMs: 0,
          },
        });
        toolCalls += 1;
        const t0 = Date.now();
        try {
          const result = await withTimeout(runTool(tool, args, ctx), TOOL_TIMEOUT_MS, `工具 ${tool}`);
          const evidence = await prisma.agentEvidence.create({
            data: {
              taskId,
              toolCallId: callRow.id,
              strategyPlanId: plan.id,
              strategyTaskId: current.id,
              datasetVersion: task.datasetVersion ?? null,
              dataFingerprint: task.dataFingerprint ?? null,
              kind: result.evidence.kind,
              label: result.evidence.label,
              source: result.evidence.source,
              sourceId: result.evidence.sourceId ?? null,
              cityAdcode: task.cityAdcode,
              algorithmVersion: result.evidence.algorithmVersion ?? null,
              params: (result.evidence.params ?? {}) as unknown as object,
              summary: (result.evidence.summary ?? {}) as unknown as object,
            },
          });
          evIds.push(evidence.id);
          const key = tool === "analyze_competition" && current.strategyId === "S4b" ? "analyze_competition@candidate" : tool;
          toolEvidence.set(key, [...(toolEvidence.get(key) ?? []), evidence.id]);
          evidenceByKind.set(result.evidence.kind, [...(evidenceByKind.get(result.evidence.kind) ?? []), evidence.id]);
          await attributeTaskEvidence({
            taskId,
            strategyTaskId: current.id,
            strategyPlanId: plan.id,
            cityAdcode: task.cityAdcode,
            ctx,
            toolEvidence,
            evidenceIds: [evidence.id],
            declaredHypothesisCode: current.hypothesisCode,
          });
          advisorEvidence.push({
            id: evidence.id,
            kind: result.evidence.kind,
            label: result.evidence.label,
            summary: result.summary.slice(0, 600),
          });
          summaries.push(result.summary);
          await prisma.agentToolCall.update({
            where: { id: callRow.id },
            data: {
              status: "ok",
              resultSummary: result.summary.slice(0, 500),
              evidence: { citations: result.citations, evidenceId: evidence.id } as unknown as object,
              sources: result.citations as unknown as object,
              durationMs: Date.now() - t0,
            },
          });
        } catch (e) {
          failed += 1;
          const msg = errorMessage(e);
          logger.warn("strategy_tool_failed", { taskId, tool, message: msg });
          await prisma.agentToolCall.update({
            where: { id: callRow.id },
            data: { status: "error", errorMessage: msg, resultSummary: "", durationMs: Date.now() - t0 },
          });
          summaries.push(`${tool} 失败：${msg}`);
          failedTools.push({ tool, error: msg });
        }
        await prisma.agentTask.update({ where: { id: taskId }, data: { toolCallCount: toolCalls } });
      }

      const hypothesisCode = current.hypothesisCode;
      if (hypothesisCode) {
        const evaluation = evaluateHypothesis(hypothesisCode, ctx, toolEvidence);
        await prisma.investigationHypothesis.update({
          where: { taskId_code: { taskId, code: hypothesisCode } },
          data: {
            status: evaluation.status,
            conclusion: evaluation.conclusion,
            confidence: evaluation.confidence,
            supportingEvidenceIds: evaluation.supportingEvidenceIds as unknown as object,
            opposingEvidenceIds: evaluation.opposingEvidenceIds as unknown as object,
            unresolved: evaluation.unresolved as unknown as object,
            toolsExecuted: [...new Set([...(tools as string[])])] as unknown as object,
            verifiedAt: new Date(),
          },
        });
      }
      await attributeTaskEvidence({
        taskId,
        strategyTaskId: current.id,
        strategyPlanId: plan.id,
        cityAdcode: task.cityAdcode,
        ctx,
        toolEvidence,
        evidenceIds: evIds,
        declaredHypothesisCode: current.hypothesisCode,
      });

      const status: StrategyTaskStatus = failed === tools.length && tools.length > 0 ? "failed" : "completed";
      await prisma.strategyTask.update({
        where: { id: current.id },
        data: {
          status,
          finishedAt: new Date(),
          summary: summaries.join("；").slice(0, 1000) || "完成",
          error: failed > 0 ? `${failed}/${tools.length} 个工具失败` : null,
          evidenceIds: evIds as unknown as object,
        },
      });
      await syncTaskPlan(taskId, plan.id);

      // S7 完成即物化候选，避免 S8/S9 失败重试时内存候选丢失；后续重试按 rank 幂等。
      if (current.strategyId === "S7" && (ctx.artifacts.candidates?.length ?? 0) > 0 && ctx.artifacts.quality?.sufficient) {
        const candEvidence = (evidenceByKind.get("candidates") ?? []).slice(-1)[0] ?? null;
        await persistCandidateDrafts(taskId, task.cityAdcode, ctx.artifacts.candidates!, candEvidence);
      }

      if (current.adjustmentId) {
        await prisma.strategyAdjustment
          .update({
            where: { id: current.adjustmentId },
            data: {
              status: status === "failed" ? "failed" : "executed",
              executionResult: {
                state: status === "failed" ? "failed" : "executed",
                strategyId: current.strategyId,
                taskStatus: status,
                summary: summaries.join("；").slice(0, 500),
                evidenceIds: evIds,
              } as unknown as object,
            },
          })
          .catch((e) => logger.warn("adjustment_execution_update_failed", { taskId, adjustmentId: current.adjustmentId, err: e }));
      }

      // ===== V2.9 Phase 2：AI 建议（模型提出 → 服务端校验 → 批准/拒绝 → 执行）=====
      if (modelAvailable) {
        try {
          if (current.strategyId === "S1" && !strategyAdvised) {
            strategyAdvised = true;
            const rt = await buildAdvisorRuntime();
            if (rt) {
              const advised = await adviseStrategy(rt);
              logger.info("ai_strategy_advice", { taskId, status: advised.status, reason: advised.reason, applied: advised.applied });
            }
          }
          if (["S2", "S3"].includes(current.strategyId) && !hypothesisAdvised) {
            hypothesisAdvised = true;
            const rt = await buildAdvisorRuntime();
            if (rt) {
              const advised = await adviseHypotheses(rt);
              logger.info("ai_hypothesis_advice", { taskId, status: advised.status, added: advised.added, reason: advised.reason });
            }
          }
          const significant = ["S2", "S3", "S4", "S5", "S7"].includes(current.strategyId) || current.strategyId.startsWith("M");
          if (significant && adjustmentsTried < 2 && advisorEvidence.length > lastAdvisedEvidenceCount) {
            lastAdvisedEvidenceCount = advisorEvidence.length;
            adjustmentsTried += 1;
            const rt = await buildAdvisorRuntime();
            if (rt) {
              const advised = await adviseAdjustment(rt);
              logger.info("ai_adjustment_advice", { taskId, status: advised.status, decision: advised.applied?.decision, reason: advised.reason });
              if (advised.status === "accepted" && advised.applied?.decision === "insert_task") {
                planCtx.round += 1;
              }
              if (advised.status === "accepted" && advised.applied?.decision === "terminate") {
                haltedReason = `AI 建议终止调查：${advised.reason ?? "证据已足够/不再具备调查价值"}`;
                await prisma.strategyTask.updateMany({
                  where: { planId: plan.id, strategyId: { notIn: ["S9", "S10"] }, status: "pending" },
                  data: { status: "skipped", summary: haltedReason },
                });
                await syncTaskPlan(taskId, plan.id);
              }
            }
          }
        } catch (e) {
          logger.warn("ai_strategy_advice_failed", { taskId, message: errorMessage(e) });
        }
      }

      // ===== 动态策略调整（证据驱动，不是固定顺序）=====
      if (current.strategyId === "S2") {
        const h2 = await prisma.investigationHypothesis.findUnique({ where: { taskId_code: { taskId, code: "H2" } } });
        if (h2?.status === "rejected" && planCtx.round < budget.maxRounds) {
          const all = await prisma.strategyTask.findMany({ where: { planId: plan.id }, orderBy: { orderIndex: "asc" } });
          await addDynamicTask({
            plan: planCtx,
            seed: {
              strategyId: "S2b",
              title: "需求集中度复核（细格网）",
              objective: "用 500m 格网与全类别样本复核需求是否只是局部集中，避免把局部 POI 当作全区需求",
              hypothesisCode: "H2",
              requiredTools: ["analyze_density"],
              dependencies: ["S2"],
              priority: 93,
              successCriteria: ["得到细格网热点与最大热点占比", "H2 可给出最终结论"],
              stopConditions: ["仍无法区分时保持 inconclusive，不强行判定"],
            },
            evidenceIds: toolEvidence.get("analyze_density") ?? [],
            reason: `H2 被否定（需求 POI 存在空间偏置），按调查策略转为更细格网的集中度复核，而不是继续放大需求结论`,
            trigger: "hypothesis_rejected",
            allTasks: all,
          });
        }
      }

      if (current.strategyId === "S7") {
        const drafts = ctx.artifacts.candidates ?? [];
        const dense = drafts.find((c) => Number(c.metrics.facilityWithinRadius ?? 0) >= 8 || Number(c.metrics.nearestFacilityM ?? 9999) < 300);
        if (dense && planCtx.round < budget.maxRounds) {
          const all = await prisma.strategyTask.findMany({ where: { planId: plan.id }, orderBy: { orderIndex: "asc" } });
          await addDynamicTask({
            plan: planCtx,
            seed: {
              strategyId: "S4b",
              title: "候选点竞争复核",
              objective: `对竞争最密集的候选（#${dense.rank} ${dense.name}）做点级竞争复核，验证「竞争激烈」是否成立`,
              hypothesisCode: "H4",
              requiredTools: ["analyze_competition"],
              dependencies: ["S7"],
              priority: 64,
              successCriteria: ["得到候选点 500/1000/2000m 站点数与最近站", "H4 更新结论"],
              stopConditions: ["无候选时跳过"],
            },
            evidenceIds: toolEvidence.get("search_candidate_areas") ?? [],
            reason: `候选 #${dense.rank} 半径内已有 ${dense.metrics.facilityWithinRadius ?? "未知"} 个站点，需点级复核竞争，而不是用全域竞争结果代替`,
            trigger: "metric_threshold",
            allTasks: all,
          });
        }
      }

      if (failed > 0 && failed === tools.length && tools.length > 0) {
        const all = await prisma.strategyTask.findMany({ where: { planId: plan.id }, orderBy: { orderIndex: "asc" } });
        await recordAdjustment({
          planId: plan.id,
          taskId,
          round: planCtx.round,
          trigger: "tool_failure",
          reason: `${current.strategyId} 的全部工具执行失败，后续结论不得依赖该任务，可信度降级`,
          before: planSnapshot(all),
          after: planSnapshot(all),
          evidenceIds: evIds,
        });
      }
    }

    // 预算/依赖导致未完成：补齐 S9/S10，保证有决策但不伪装成功
    if (!decision) {
      const tasks = await prisma.strategyTask.findMany({ where: { planId: plan.id }, orderBy: { orderIndex: "asc" } });
      const unfinished = tasks.filter((t) => ["pending", "running", "blocked"].includes(t.status));
      if (unfinished.length > 0) {
        await prisma.strategyTask.updateMany({
          where: { planId: plan.id, status: { in: ["pending", "running", "blocked"] } },
          data: { status: "skipped", summary: haltedReason ?? "调查提前结束" },
        });
      }
      const hypothesesNow = await prisma.investigationHypothesis.findMany({ where: { planId: plan.id }, select: { code: true, status: true } });
      const quality = ctx.artifacts.quality ?? null;
      const trust = computeTrust({
        quality,
        datasetCompleteness: ctx.artifacts.dataset?.completeness ?? 0,
        datasetUpdatedAt: ctx.artifacts.dataset?.lastCollectedAt ?? null,
        evidenceCount: [...toolEvidence.values()].flat().length,
        spatialEvidenceCount: evidenceByKind.get("spatial_coverage")?.length ?? 0,
        candidateCount: (ctx.artifacts.candidates ?? []).length,
        modelJudgementComplete: false,
        mode: "strategy",
      });
      decision = decideFromEvidence({
        candidates: ctx.artifacts.candidates ?? [],
        trust,
        quality,
        hypotheses: hypothesesNow,
        dataInsufficient: quality ? !quality.sufficient : true,
        haltedReason,
      });
      risk = risk ?? assessCandidateRisks(ctx, evidenceByKind);
      if (!decision || !risk) throw Errors.invalid("数据不足决策生成失败：决策或风险为空");
      const finalDecision = decision;
      const finalRisk = risk;
      const valid = (await validateEvidenceIds(taskId, task.cityAdcode, [...(evidenceByKind.get("data_quality") ?? []), ...(evidenceByKind.get("candidates") ?? [])])).valid;
      const h1Now = hypothesesNow.find((h) => h.code === "H1");
      await prisma.$transaction(async (tx) => {
        const decisionRow = await upsertDecisionGuarded(
          tx,
          taskId,
          {
            taskId,
            recommendedCandidateId: null,
            rationale: `${finalDecision.rationale}${haltedReason ? `（调查提前结束：${haltedReason}）` : ""}`,
            uncertainty: finalRisk.unverified as unknown as object,
            evidenceIds: valid as unknown as object,
            counterQuestions: finalRisk.counterQuestions as unknown as object,
            confidence: "low",
            decisionType: "insufficient_data",
            conditions: [] as unknown as object,
            riskAssessment: finalRisk as unknown as object,
            nextActions: finalDecision.nextActions as unknown as object,
            strategyPlanId: plan.id,
          },
          {},
          "decision_updated",
        );
        await replaceDecisionHypotheses(
          {
            decisionId: decisionRow.id,
            taskId,
            strategyPlanId: plan.id,
            cityAdcode: task.cityAdcode,
            usageHints:
              h1Now?.status === "rejected"
                ? [{ code: "H1", usageType: "opposes_decision", rationale: "H1 被否定，触发数据不足结论" }]
                : [],
          },
          tx,
        );
      });
      decision = { ...finalDecision, decisionType: "insufficient_data", recommendedCandidateId: null, confidence: "low" };
    }

    // 候选落库（与 V2.5 一致：仅在数据充分且筛选成功时）
    const drafts = ctx.artifacts.candidates ?? [];
    const quality = ctx.artifacts.quality ?? null;
    if (drafts.length > 0 && quality?.sufficient) {
      const existingCount = await prisma.agentCandidate.count({ where: { taskId } });
      if (existingCount === 0) {
        const candEvidence = (evidenceByKind.get("candidates") ?? [])[0] ?? null;
        for (const d of drafts) {
          await prisma.agentCandidate.create({
            data: {
              taskId,
              rank: d.rank,
              name: d.name,
              cityAdcode: task.cityAdcode,
              districtName: d.districtName,
              districtBasis: d.districtBasis,
              centerLng: d.centerLng,
              centerLat: d.centerLat,
              cellM: d.cellM,
              score: d.score,
              grade: d.grade,
              confidence: d.confidence,
              metrics: d.metrics as unknown as object,
              coverage: (d.coverage ?? {}) as unknown as object,
              competition: (d.competition ?? {}) as unknown as object,
              strengths: d.strengths as unknown as object,
              risks: d.risks as unknown as object,
              investigations: d.investigations as unknown as object,
              aiJudgement: Prisma.JsonNull,
              evidenceId: candEvidence,
            },
          });
        }
      }
    }

    const finalTasks = await prisma.strategyTask.findMany({ where: { planId: plan.id }, orderBy: { orderIndex: "asc" } });
    const failedTasks = finalTasks.filter((t) => t.status === "failed");
    const trust = computeTrust({
      quality: ctx.artifacts.quality ?? null,
      datasetCompleteness: ctx.artifacts.dataset?.completeness ?? 0,
      datasetUpdatedAt: ctx.artifacts.dataset?.lastCollectedAt ?? null,
      evidenceCount: [...toolEvidence.values()].flat().length,
      spatialEvidenceCount:
        (evidenceByKind.get("spatial_coverage")?.length ?? 0) +
        (evidenceByKind.get("spatial_density")?.length ?? 0) +
        (evidenceByKind.get("spatial_competition")?.length ?? 0) +
        (evidenceByKind.get("spatial_blindspots")?.length ?? 0),
      candidateCount: drafts.length,
      modelJudgementComplete: false,
      mode: "strategy",
    });

    // Phase 2：模型不再做自由文本复核，改由 S9 的 challengeDecision 承担（含证据校验与预算）
    const modelNarrative = challengeReview
      ? `AI 反向复核（${challengeReview.items.length} 条，高风险 ${challengeReview.highSeverityCount}）：${challengeReview.items.map((c) => c.challenge).slice(0, 3).join("；")}`
      : null;

    if (decision) {
      const finalConfidence = decision.confidence;
      await prisma.$transaction(async (tx) => {
        await updateDecisionGuarded(tx, taskId, { modelNarrative, confidence: finalConfidence }, "decision_updated");
      });
    }

    // AI 提出但未被工具证据验证的假设：明确标记为 inconclusive，不冒充结论
    await prisma.investigationHypothesis.updateMany({
      where: { planId: plan.id, source: "model", status: "pending" },
      data: { status: "inconclusive", conclusion: "AI 提出的假设尚未获得足够真实证据验证", verifiedAt: new Date() },
    });

    try { await finalizeCandidateLifecycle(taskId); } catch (e) { logger.error("candidate_lifecycle_failed", { taskId, err: e }); }
    const report = await createAgentReport(taskId);

    const planStatus = failedTasks.length > 0 ? "completed" : haltedReason ? "blocked" : "completed";
    const planNow = await prisma.strategyPlan.findUnique({
      where: { id: plan.id },
      select: { strategyCalls: true, hypothesisCalls: true, adjustmentCalls: true, challengeCalls: true, modelInputTokens: true, modelOutputTokens: true },
    });
    const modelCallRows = await prisma.strategyModelCall.findMany({ where: { planId: plan.id }, select: { purpose: true, status: true, accepted: true } });
    const acceptedModelCalls = modelCallRows.filter((r) => r.accepted).length;
    const failedModelCalls = modelCallRows.filter((r) => r.status === "failed" || r.status === "timeout").length;
    const totalModelCalls = planNow ? planNow.strategyCalls + planNow.hypothesisCalls + planNow.adjustmentCalls + planNow.challengeCalls : 0;
    modelCalls = totalModelCalls;
    const modelError =
      totalModelCalls > 0 && acceptedModelCalls === 0
        ? `AI 策略调用 ${totalModelCalls} 次均未生效（失败 ${failedModelCalls} 次或被服务端拒绝），已按确定性规则执行`
        : failedModelCalls > 0
          ? `部分 AI 调用失败（${failedModelCalls} 次），其余按规则降级执行`
          : null;

    await prisma.strategyPlan.update({
      where: { id: plan.id },
      data: {
        status: planStatus,
        blockedReason: haltedReason,
        finishedAt: new Date(),
        summary:
          decision?.decisionType === "insufficient_data"
            ? `数据不足：${haltedReason ?? "未达到分析门槛"}`
            : `完成 ${finalTasks.filter((t) => t.status === "completed").length}/${finalTasks.length} 个策略任务，决策 ${decision?.decisionType ?? "unknown"}；AI 建议采纳 ${acceptedModelCalls}/${totalModelCalls}`,
      },
    });
    await prisma.agentTask.update({
      where: { id: taskId },
      data: { modelCalls: totalModelCalls, modelError },
    });

    const summary =
      decision?.decisionType === "insufficient_data"
        ? `数据不足，未生成推荐。${decision.rationale}`
        : decision?.decisionType === "not_recommended"
          ? `未见可推荐区域。${decision.rationale}`
          : `策略调查完成（${finalTasks.filter((t) => t.status === "completed").length} 个任务，${toolCalls} 次工具调用）：${decision?.rationale ?? ""}${modelNarrative ? `\n\n${modelNarrative}` : ""}`;

    if (await isSuperseded(taskId, startedAt)) return;
    await prisma.agentTask.update({
      where: { id: taskId },
      data: {
        status: "succeeded",
        progress: 100,
        finishedAt: new Date(),
        summary,
        reportId: report.id,
        toolCallCount: toolCalls,
        modelCalls,
        trust: trust as unknown as object,
        mode: "strategy",
      },
    });
    await syncTaskPlan(taskId, plan.id);

    if (task.conversationId) {
      await prisma.chatMessage.create({
        data: {
          sessionId: task.conversationId,
          role: "assistant",
          content: summary,
          payload: { taskId, reportId: report.id, decisionType: decision?.decisionType, strategyPlanId: plan.id } as unknown as object,
        },
      });
    }
  } catch (e) {
    const msg = errorMessage(e);
    logger.warn("strategy_task_failed", { taskId, message: msg, toolCalls });
    await prisma.strategyPlan.updateMany({ where: { id: plan.id }, data: { status: "failed", finishedAt: new Date(), blockedReason: msg } });
    await prisma.strategyTask.updateMany({
      where: { planId: plan.id, status: { in: ["pending", "running"] } },
      data: { status: "failed", error: msg, finishedAt: new Date() },
    });
    await prisma.agentTask.update({
      where: { id: taskId },
      data: { status: "failed", error: msg, finishedAt: new Date(), toolCallCount: toolCalls, modelCalls },
    });
    if (task.conversationId) {
      await prisma.chatMessage.create({
        data: { sessionId: task.conversationId, role: "assistant", content: `策略调查失败：${msg}。未生成候选或报告，可重试。`, payload: { taskId, failed: true } as unknown as object },
      });
    }
  }
}
