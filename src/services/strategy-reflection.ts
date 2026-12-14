import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";

/**
 * V2.10 Phase 0：确定性策略复盘。
 *
 * 约束：
 * - 纯服务端规则计算，不调用任何 AI / 模型；
 * - 只读调查事实，不修改 AgentTask / StrategyPlan / StrategyTask / Evidence / Decision；
 * - 同一输入产生同一 inputHash，重复 POST 返回已有版本；
 * - 新事实产生新版本并追加保存，历史版本只标记 superseded，不覆盖内容。
 */

type Db = Prisma.TransactionClient | typeof prisma;

export interface MetricDefinition {
  name: string;
  formula: string;
  source: string;
  denominator: string;
  missingData: string;
  recomputable: boolean;
  scope: string;
}

export interface ReflectionScopeInput {
  taskId?: string;
  investigationId?: string;
  cityAdcode: string;
  kind?: "task_complete" | "investigation_complete" | "manual";
}

export type GoalCoverageStatus = "covered" | "partial" | "uncovered" | "unknown";

interface TaskRow {
  id: string;
  investigationId: string | null;
  cityAdcode: string;
  status: string;
  datasetVersion: string | null;
  dataFingerprint: string | null;
  error: string | null;
  strategyPlan: {
    id: string;
    taskId: string;
    status: string;
    focus: unknown;
    blockedReason: string | null;
    maxToolCalls: number;
    timeBudgetMs: number;
    maxStrategyCalls: number;
    maxHypothesisCalls: number;
    maxAdjustmentCalls: number;
    maxChallengeCalls: number;
    strategyCalls: number;
    hypothesisCalls: number;
    adjustmentCalls: number;
    challengeCalls: number;
    startedAt: Date | null;
    finishedAt: Date | null;
    tasks: Array<{
      id: string;
      strategyId: string;
      title: string;
      objective: string;
      hypothesisCode: string | null;
      status: string;
      successCriteria: unknown;
      evidenceIds: unknown;
    }>;
  } | null;
  decision: {
    id: string;
    decisionType: string;
    recommendedCandidateId: string | null;
    evidenceIds: unknown;
  } | null;
}

interface Facts {
  scope: { level: "task" | "investigation"; taskId: string | null; investigationId: string | null; cityAdcode: string; scopeKey: string };
  tasks: TaskRow[];
  hypotheses: Array<{
    id: string;
    taskId: string;
    code: string;
    statement: string;
    status: string;
    confidence: string;
    conclusion: string | null;
    supportingEvidenceIds: unknown;
    opposingEvidenceIds: unknown;
    verifiedAt: Date | null;
  }>;
  toolCalls: Array<{
    id: string;
    taskId: string | null;
    strategyTaskId: string | null;
    tool: string;
    status: string;
    isSimulated: boolean;
    durationMs: number;
    createdAt: Date;
  }>;
  evidence: Array<{
    id: string;
    taskId: string;
    strategyPlanId: string | null;
    strategyTaskId: string | null;
    kind: string;
    label: string;
    source: string;
    datasetVersion: string | null;
    dataFingerprint: string | null;
    summary: unknown;
    params: unknown;
    createdAt: Date;
  }>;
  modelCalls: Array<{
    id: string;
    taskId: string;
    planId: string;
    purpose: string;
    status: string;
    accepted: boolean;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
  }>;
}

function stable(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256(value: unknown): string {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
}

function isoOrNull(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Number((numerator / denominator).toFixed(4)) : null;
}

const DEFINITIONS: Record<string, MetricDefinition> = {
  totalTasks: {
    name: "策略任务总数",
    formula: "count(StrategyTask)",
    source: "StrategyTask",
    denominator: "无（总任务数）",
    missingData: "无任务记 0",
    recomputable: true,
    scope: "task / investigation",
  },
  completedTasks: {
    name: "已完成策略任务数",
    formula: "count(StrategyTask.status=completed)",
    source: "StrategyTask.status",
    denominator: "无",
    missingData: "按数据库实际状态统计",
    recomputable: true,
    scope: "task / investigation",
  },
  failedTasks: {
    name: "失败策略任务数",
    formula: "count(StrategyTask.status=failed)",
    source: "StrategyTask.status",
    denominator: "无",
    missingData: "blocked 不计入 failed，单独统计",
    recomputable: true,
    scope: "task / investigation",
  },
  skippedTasks: {
    name: "跳过策略任务数",
    formula: "count(StrategyTask.status=skipped)",
    source: "StrategyTask.status",
    denominator: "无",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  pendingTasks: {
    name: "未结束策略任务数",
    formula: "count(StrategyTask.status in pending/running/blocked)",
    source: "StrategyTask.status",
    denominator: "无",
    missingData: "blocked 单列 blockedTasks",
    recomputable: true,
    scope: "task / investigation",
  },
  blockedTasks: {
    name: "阻塞策略任务数",
    formula: "count(StrategyTask.status=blocked)",
    source: "StrategyTask.status",
    denominator: "无",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  taskSuccessRate: {
    name: "策略任务成功率",
    formula: "completedTasks / (completedTasks + failedTasks)",
    source: "StrategyTask.status",
    denominator: "completed + failed；skipped/pending/running/blocked 不进入分母",
    missingData: "分母为 0 时为 null，不伪造 100%",
    recomputable: true,
    scope: "task / investigation",
  },
  totalToolCalls: {
    name: "业务工具调用总数",
    formula: "count(AgentToolCall) where isSimulated=false and tool<>model_risk_review",
    source: "AgentToolCall",
    denominator: "无",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  successfulToolCalls: {
    name: "成功工具调用数",
    formula: "count(status=ok)",
    source: "AgentToolCall.status",
    denominator: "无",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  failedToolCalls: {
    name: "失败工具调用数",
    formula: "count(status=error)",
    source: "AgentToolCall.status",
    denominator: "无",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  toolSuccessRate: {
    name: "工具调用成功率",
    formula: "successfulToolCalls / totalToolCalls",
    source: "AgentToolCall.status",
    denominator: "totalToolCalls；排除 isSimulated 与 model_risk_review",
    missingData: "分母为 0 时为 null",
    recomputable: true,
    scope: "task / investigation",
  },
  totalToolLatencyMs: {
    name: "工具调用总耗时",
    formula: "sum(AgentToolCall.durationMs)",
    source: "AgentToolCall.durationMs",
    denominator: "无",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  totalEvidence: {
    name: "证据总数",
    formula: "count(AgentEvidence)",
    source: "AgentEvidence",
    denominator: "无",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  evidenceByKind: {
    name: "证据按类型分布",
    formula: "groupBy(AgentEvidence.kind) count",
    source: "AgentEvidence.kind",
    denominator: "totalEvidence",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  evidenceBySource: {
    name: "证据按来源分布",
    formula: "groupBy(AgentEvidence.source) count",
    source: "AgentEvidence.source",
    denominator: "totalEvidence",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  evidenceLinkedToStrategyTask: {
    name: "已关联策略任务的证据数",
    formula: "count(AgentEvidence.strategyTaskId is not null)",
    source: "AgentEvidence.strategyTaskId",
    denominator: "totalEvidence",
    missingData: "历史 NULL 原样保留，不猜测回填",
    recomputable: true,
    scope: "task / investigation",
  },
  evidenceWithoutStrategyTask: {
    name: "未关联策略任务的证据数",
    formula: "count(AgentEvidence.strategyTaskId is null)",
    source: "AgentEvidence.strategyTaskId",
    denominator: "totalEvidence",
    missingData: "历史 NULL 表示未知，不等同于业务失败",
    recomputable: true,
    scope: "task / investigation",
  },
  evidenceLinkRateToStrategyTask: {
    name: "证据-策略任务关联率",
    formula: "evidenceLinkedToStrategyTask / totalEvidence",
    source: "AgentEvidence.strategyTaskId",
    denominator: "totalEvidence；为 0 时返回 null",
    missingData: "历史 NULL 保留，不猜测回填",
    recomputable: true,
    scope: "task / investigation",
  },
  evidenceLinkRateToHypothesis: {
    name: "证据-假设关联率",
    formula: "evidenceLinkedToHypothesis / totalEvidence",
    source: "InvestigationHypothesis.supportingEvidenceIds/opposingEvidenceIds",
    denominator: "totalEvidence；为 0 时返回 null",
    missingData: "仅统计被假设显式引用的证据",
    recomputable: true,
    scope: "task / investigation",
  },
  evidenceLinkedToHypothesis: {
    name: "被假设引用的证据数",
    formula: "count(distinct evidenceId in InvestigationHypothesis.supportingEvidenceIds / opposingEvidenceIds)",
    source: "InvestigationHypothesis",
    denominator: "totalEvidence",
    missingData: "仅有被假设显式引用的证据计入；未引用不等于无效",
    recomputable: true,
    scope: "task / investigation",
  },
  totalHypotheses: {
    name: "假设总数",
    formula: "count(InvestigationHypothesis)",
    source: "InvestigationHypothesis",
    denominator: "无",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  hypothesisCoverage: {
    name: "假设验证覆盖率",
    formula: "(supported + rejected + inconclusive) / totalHypotheses",
    source: "InvestigationHypothesis.status",
    denominator: "totalHypotheses；pending 未验证",
    missingData: "总数为 0 时为 null",
    recomputable: true,
    scope: "task / investigation",
  },
  supportedHypotheses: {
    name: "成立假设数",
    formula: "count(InvestigationHypothesis.status=supported)",
    source: "InvestigationHypothesis.status",
    denominator: "totalHypotheses",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  rejectedHypotheses: {
    name: "否定假设数",
    formula: "count(InvestigationHypothesis.status=rejected)",
    source: "InvestigationHypothesis.status",
    denominator: "totalHypotheses",
    missingData: "沿用现有 rejected 语义，阶段 0 不改变业务含义",
    recomputable: true,
    scope: "task / investigation",
  },
  inconclusiveHypotheses: {
    name: "证据不足假设数",
    formula: "count(InvestigationHypothesis.status=inconclusive)",
    source: "InvestigationHypothesis.status",
    denominator: "totalHypotheses",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  pendingHypotheses: {
    name: "未验证假设数",
    formula: "count(InvestigationHypothesis.status=pending)",
    source: "InvestigationHypothesis.status",
    denominator: "totalHypotheses",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  modelCallCount: {
    name: "模型调用次数",
    formula: "count(StrategyModelCall)",
    source: "StrategyModelCall",
    denominator: "无",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  inputTokens: {
    name: "输入 Token 数",
    formula: "sum(StrategyModelCall.inputTokens) when usage is known",
    source: "StrategyModelCall.inputTokens",
    denominator: "无",
    missingData: "若所有调用均为默认 0，返回 null 并标记 unknown；部分缺失返回已知下界并标记 partial",
    recomputable: true,
    scope: "task / investigation",
  },
  outputTokens: {
    name: "输出 Token 数",
    formula: "sum(StrategyModelCall.outputTokens) when usage is known",
    source: "StrategyModelCall.outputTokens",
    denominator: "无",
    missingData: "同 inputTokens",
    recomputable: true,
    scope: "task / investigation",
  },
  inputTokensStatus: {
    name: "输入 Token 完整度",
    formula: "complete（全部调用 >0）/ partial（部分 >0）/ unknown（全部为 0 或无调用）",
    source: "StrategyModelCall.inputTokens",
    denominator: "modelCallCount",
    missingData: "unknown 不补零",
    recomputable: true,
    scope: "task / investigation",
  },
  outputTokensStatus: {
    name: "输出 Token 完整度",
    formula: "complete / partial / unknown",
    source: "StrategyModelCall.outputTokens",
    denominator: "modelCallCount",
    missingData: "unknown 不补零",
    recomputable: true,
    scope: "task / investigation",
  },
  totalLatencyMs: {
    name: "模型调用总耗时",
    formula: "sum(StrategyModelCall.latencyMs)",
    source: "StrategyModelCall.latencyMs",
    denominator: "无",
    missingData: "无",
    recomputable: true,
    scope: "task / investigation",
  },
  budgetUsage: {
    name: "预算使用情况",
    formula: "modelCalls / 模型调用预算；toolCalls / 工具预算；elapsedMs / 时间预算",
    source: "StrategyPlan 预算字段、实际 counts、时间戳",
    denominator: "plan 配置预算",
    missingData: "缺少预算字段时为 null",
    recomputable: true,
    scope: "task / investigation",
  },
  goalCoverage: {
    name: "调查目标覆盖",
    formula: "按 StrategyPlan.focus 关键词匹配 StrategyTask，结合任务状态判定 covered/partial/uncovered/unknown",
    source: "StrategyPlan.focus、StrategyTask.objective/title/status",
    denominator: "covered + partial + uncovered；unknown 单列",
    missingData: "无法映射的关注项标记 unknown，不用模型主观评价补齐",
    recomputable: true,
    scope: "task / investigation",
  },
  dataQuality: {
    name: "数据质量（分维度）",
    formula: "从 data_quality 证据读取类别完整度、空间代表性、覆盖范围、时效性",
    source: "AgentEvidence(kind=data_quality)",
    denominator: "各维度独立；不做综合分",
    missingData: "缺失维度标记 unknown，不把类别完整度当空间代表性",
    recomputable: true,
    scope: "task / investigation",
  },
};

const FOCUS_RULES: Array<{ test: RegExp; taskPattern: RegExp; label: string }> = [
  { test: /数据.*(足够|充分)|是否足以支撑/, taskPattern: /S1(?!\d)|数据质量|数据充分|dataset|quality|H1/i, label: "数据充分性" },
  { test: /代表性|空间.*代表/, taskPattern: /代表|空间|POI|H2|S2/i, label: "空间代表性" },
  { test: /供给缺口|供给/, taskPattern: /供给|缺口|H3|S5/i, label: "供给缺口" },
  { test: /竞争|可进入/, taskPattern: /竞争|密度|H4|S4/i, label: "竞争结构" },
  { test: /盲区/, taskPattern: /盲区|H5|S6/i, label: "盲区" },
  { test: /候选.*差异|区分/, taskPattern: /候选|比较|H6|S10/i, label: "候选差异" },
];

function taskText(t: NonNullable<TaskRow["strategyPlan"]>["tasks"][number]): string {
  return `${t.strategyId} ${t.title} ${t.objective} ${t.hypothesisCode ?? ""}`;
}

function goalCoverage(tasks: TaskRow[]) {
  const items: Array<{
    scopeTaskId: string | null;
    focus: string;
    interpretation: string | null;
    status: GoalCoverageStatus;
    matchedTaskIds: string[];
    reason: string;
  }> = [];
  for (const task of tasks) {
    const plan = task.strategyPlan;
    if (!plan) continue;
    const focusItems = asStringArray(plan.focus);
    for (const focus of focusItems) {
      const rule = FOCUS_RULES.find((r) => r.test.test(focus));
      if (!rule) {
        items.push({
          scopeTaskId: task.id,
          focus,
          interpretation: null,
          status: "unknown",
          matchedTaskIds: [],
          reason: "没有可确定的关键词映射规则，阶段 0 不猜测覆盖状态",
        });
        continue;
      }
      const matched = plan.tasks.filter((t) => rule.taskPattern.test(taskText(t)));
      if (matched.length === 0) {
        items.push({
          scopeTaskId: task.id,
          focus,
          interpretation: rule.label,
          status: "uncovered",
          matchedTaskIds: [],
          reason: "没有找到与该关注项对应的策略任务",
        });
        continue;
      }
      const completed = matched.filter((t) => t.status === "completed");
      const status: GoalCoverageStatus =
        completed.length === matched.length ? "covered" : completed.length > 0 ? "partial" : "uncovered";
      items.push({
        scopeTaskId: task.id,
        focus,
        interpretation: rule.label,
        status,
        matchedTaskIds: matched.map((t) => t.id),
        reason: `匹配 ${matched.length} 个任务，completed ${completed.length} 个；covered 仅表示有已完成策略任务覆盖，不代表目标已被证明`,
      });
    }
  }
  const counts = {
    covered: items.filter((i) => i.status === "covered").length,
    partial: items.filter((i) => i.status === "partial").length,
    uncovered: items.filter((i) => i.status === "uncovered").length,
    unknown: items.filter((i) => i.status === "unknown").length,
  };
  return {
    items,
    ...counts,
    coverageRate: ratio(counts.covered, counts.covered + counts.partial + counts.uncovered),
    denominator: "covered + partial + uncovered；unknown 不进入分母",
    note: "基于任务状态与关注项关键词的确定性覆盖，不使用模型主观评价；covered 不代表目标已被证据证明。",
  };
}

function dataQuality(facts: Facts) {
  const rows = facts.evidence
    .filter((e) => e.kind === "data_quality")
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const latest = rows[0];
  const summary = latest ? asObject(latest.summary) : null;
  if (!latest || !summary) {
    return {
      status: "unknown" as const,
      evidenceId: latest?.id ?? null,
      note: "没有可解析的 data_quality 证据，类别完整度/空间代表性/覆盖范围/时效性均为 unknown",
      categoryCompleteness: { status: "unknown", ratio: null, categoriesWithData: null, categoryTotal: null },
      spatialRepresentativeness: { status: "unknown", occupancy500m: null, topGridShare: null, level: null, sufficient: null, districtsCovered: null, cacheQueryCenters: null },
      coverageRange: { status: "unknown", districtsCovered: null, cacheQueryCenters: null },
      timeliness: { status: "unknown", dataUpdatedAt: null, assessedAt: null, ageDays: null },
    };
  }
  const demandCategories = asObject(summary.demandCategories) ?? {};
  const params = asObject(latest.params) ?? {};
  const configured = asStringArray(params.demandCategories);
  const categoriesWithData = Object.entries(demandCategories).filter(([, v]) => (asNumber(v) ?? 0) > 0).length;
  const categoryTotal = configured.length > 0 ? configured.length : null;
  const categoryRatio = categoryTotal ? ratio(categoriesWithData, categoryTotal) : null;
  const occupancy500m = asNumber(summary.occupancy500m);
  const topGridShare = asNumber(summary.topGridShare);
  const level = typeof summary.level === "string" ? summary.level : null;
  const sufficient = typeof summary.sufficient === "boolean" ? summary.sufficient : null;
  const districtsCovered = asNumber(summary.districtsCovered);
  const cacheQueryCenters = asNumber(summary.cacheQueryCenters);
  const assessedAt = typeof summary.updatedAt === "string" ? summary.updatedAt : latest.createdAt.toISOString();
  return {
    status: "assessed" as const,
    evidenceId: latest.id,
    note: "类别完整度、空间代表性、覆盖范围、时效性分别计算；不生成综合数据质量分。",
    categoryCompleteness: {
      status: categoryTotal ? "assessed" : "unknown",
      ratio: categoryRatio,
      categoriesWithData,
      categoryTotal,
      formula: "有样本的需求类别数 / 配置的需求类别数",
      note: "类别完整度不是空间覆盖率。",
    },
    spatialRepresentativeness: {
      status: occupancy500m !== null || topGridShare !== null ? "assessed" : "unknown",
      occupancy500m,
      topGridShare,
      level,
      sufficient,
      districtsCovered,
      cacheQueryCenters,
      note: "沿用现有 DataQualityAssessment 的代表性字段，不换算成综合评分。",
    },
    coverageRange: {
      status: "unknown" as const,
      districtsCovered,
      cacheQueryCenters,
      note: "证据未保存城市区县总数或目标范围分母，无法计算覆盖率；只记录已覆盖区县数与检索中心数。",
    },
    timeliness: {
      status: "unknown" as const,
      dataUpdatedAt: null,
      assessedAt,
      ageDays: null,
      note: "当前证据只保存评估时间，未保存数据源采集/更新时间，不能把评估时间当作数据时效。",
    },
  };
}

export function computeMetrics(facts: Facts) {
  const tasks = facts.tasks.flatMap((t) => t.strategyPlan?.tasks ?? []);
  const totalTasks = tasks.length;
  const byStatus = (status: string) => tasks.filter((t) => t.status === status).length;
  const completedTasks = byStatus("completed");
  const failedTasks = byStatus("failed");
  const skippedTasks = byStatus("skipped");
  const blockedTasks = byStatus("blocked");
  const pendingTasks = byStatus("pending") + byStatus("running") + blockedTasks;
  const taskSuccessRate = ratio(completedTasks, completedTasks + failedTasks);

  const businessTools = facts.toolCalls.filter((c) => !c.isSimulated && c.tool !== "model_risk_review");
  const successfulToolCalls = businessTools.filter((c) => c.status === "ok").length;
  const failedToolCalls = businessTools.filter((c) => c.status === "error").length;
  const toolSuccessRate = ratio(successfulToolCalls, businessTools.length);
  const totalToolLatencyMs = businessTools.reduce((sum, c) => sum + c.durationMs, 0);

  const evidenceByKind: Record<string, number> = {};
  const evidenceBySource: Record<string, number> = {};
  for (const e of facts.evidence) {
    evidenceByKind[e.kind] = (evidenceByKind[e.kind] ?? 0) + 1;
    evidenceBySource[e.source] = (evidenceBySource[e.source] ?? 0) + 1;
  }
  const linkedEvidence = facts.evidence.filter((e) => e.strategyTaskId !== null);
  const hypothesisEvidenceIds = new Set(
    facts.hypotheses.flatMap((h) => [...asStringArray(h.supportingEvidenceIds), ...asStringArray(h.opposingEvidenceIds)]),
  );
  const evidenceLinkedToHypothesis = facts.evidence.filter((e) => hypothesisEvidenceIds.has(e.id)).length;

  const byHypothesisStatus = (status: string) => facts.hypotheses.filter((h) => h.status === status).length;
  const totalHypotheses = facts.hypotheses.length;
  const supportedHypotheses = byHypothesisStatus("supported");
  const rejectedHypotheses = byHypothesisStatus("rejected");
  const inconclusiveHypotheses = byHypothesisStatus("inconclusive");
  const pendingHypotheses = byHypothesisStatus("pending");
  const hypothesisCoverage = ratio(supportedHypotheses + rejectedHypotheses + inconclusiveHypotheses, totalHypotheses);

  const inputTokensKnownCalls = facts.modelCalls.filter((c) => c.inputTokens > 0).length;
  const outputTokensKnownCalls = facts.modelCalls.filter((c) => c.outputTokens > 0).length;
  const inputTokensSum = facts.modelCalls.reduce((sum, c) => sum + c.inputTokens, 0);
  const outputTokensSum = facts.modelCalls.reduce((sum, c) => sum + c.outputTokens, 0);
  const tokenStatus = (known: number, total: number) =>
    total === 0 ? "unknown" : known === total ? "complete" : known === 0 ? "unknown" : "partial";

  const plans = facts.tasks.map((t) => t.strategyPlan).filter((p): p is NonNullable<TaskRow["strategyPlan"]> => Boolean(p));
  const modelBudget = plans.reduce((sum, p) => sum + p.maxStrategyCalls + p.maxHypothesisCalls + p.maxAdjustmentCalls + p.maxChallengeCalls, 0);
  const modelUsed = facts.modelCalls.length;
  const toolBudget = plans.reduce((sum, p) => sum + p.maxToolCalls, 0);
  const elapsedMs = facts.tasks.every((t) => t.strategyPlan?.startedAt && t.strategyPlan.finishedAt)
    ? facts.tasks.reduce((sum, t) => sum + ((t.strategyPlan?.finishedAt?.getTime() ?? 0) - (t.strategyPlan?.startedAt?.getTime() ?? 0)), 0)
    : null;
  const timeBudget = plans.reduce((sum, p) => sum + p.timeBudgetMs, 0);
  const modelUsageRatio = ratio(modelUsed, modelBudget);
  const toolUsageRatio = ratio(businessTools.length, toolBudget);
  const timeUsageRatio = elapsedMs === null ? null : ratio(elapsedMs, timeBudget);

  const goal = goalCoverage(facts.tasks);
  const data = dataQuality(facts);

  const assumptionSummary = {
    total: totalHypotheses,
    byStatus: {
      supported: supportedHypotheses,
      rejected: rejectedHypotheses,
      inconclusive: inconclusiveHypotheses,
      pending: pendingHypotheses,
    },
    coverage: hypothesisCoverage,
    items: facts.hypotheses
      .map((h) => ({
        code: h.code,
        statement: h.statement,
        status: h.status,
        confidence: h.confidence,
        conclusion: h.conclusion,
        evidenceCount: new Set([...asStringArray(h.supportingEvidenceIds), ...asStringArray(h.opposingEvidenceIds)]).size,
        verifiedAt: h.verifiedAt?.toISOString() ?? null,
      }))
      .sort((a, b) => a.code.localeCompare(b.code)),
    note: "沿用现有 supported/rejected/inconclusive/pending 语义；阶段 0 不改变 rejected 的业务含义。",
  };

  const metrics = {
    scope: facts.scope,
    taskExecution: {
      totalTasks,
      completedTasks,
      failedTasks,
      skippedTasks,
      blockedTasks,
      pendingTasks,
      taskSuccessRate,
    },
    toolCalls: {
      totalToolCalls: businessTools.length,
      successfulToolCalls,
      failedToolCalls,
      toolSuccessRate,
      totalToolLatencyMs,
      excluded: {
        simulated: facts.toolCalls.filter((c) => c.isSimulated).length,
        modelRiskReview: facts.toolCalls.filter((c) => c.tool === "model_risk_review").length,
      },
    },
    evidence: {
      totalEvidence: facts.evidence.length,
      evidenceByKind,
      evidenceBySource,
      evidenceLinkedToStrategyTask: linkedEvidence.length,
      evidenceWithoutStrategyTask: facts.evidence.length - linkedEvidence.length,
      evidenceLinkedToHypothesis,
      evidenceLinkRateToStrategyTask: ratio(linkedEvidence.length, facts.evidence.length),
      evidenceLinkRateToHypothesis: ratio(evidenceLinkedToHypothesis, facts.evidence.length),
      note: "不同 evidence ID 不自动等同于不同有效信息；当前没有可靠去重机制，因此只统计 ID 数量。历史 NULL 不猜测回填。",
    },
    hypotheses: {
      totalHypotheses,
      supportedHypotheses,
      rejectedHypotheses,
      inconclusiveHypotheses,
      pendingHypotheses,
      hypothesisCoverage,
    },
    cost: {
      modelCallCount: facts.modelCalls.length,
      inputTokens: inputTokensKnownCalls === 0 ? null : inputTokensSum,
      outputTokens: outputTokensKnownCalls === 0 ? null : outputTokensSum,
      inputTokensStatus: tokenStatus(inputTokensKnownCalls, facts.modelCalls.length),
      outputTokensStatus: tokenStatus(outputTokensKnownCalls, facts.modelCalls.length),
      inputTokensKnownCalls,
      outputTokensKnownCalls,
      totalLatencyMs: facts.modelCalls.reduce((sum, c) => sum + c.latencyMs, 0),
      toolCallCount: businessTools.length,
      budgetUsage: {
        modelCallsUsed: modelUsed,
        modelCallBudget: modelBudget,
        modelUsageRatio,
        toolCallsUsed: businessTools.length,
        toolCallBudget: toolBudget,
        toolUsageRatio,
        elapsedMs,
        timeBudgetMs: timeBudget,
        timeUsageRatio,
        exhausted: [modelUsageRatio, toolUsageRatio, timeUsageRatio].some((r) => r !== null && r >= 1),
      },
      tokenNote: "Token 为 0 可能是模型供应商未返回 usage，也可能是真实 0；当前表无法区分，因此全 0 时返回 null 并标记 unknown，部分有值时返回已知下界并标记 partial。",
    },
    goalCoverage: goal,
    dataQuality: data,
    assumptionSummary,
    definitions: DEFINITIONS,
  };
  return metrics;
}

async function loadFacts(
  db: Db,
  scope: { level: "task" | "investigation"; taskId: string | null; investigationId: string | null; cityAdcode: string; scopeKey: string },
): Promise<Facts> {
  const tasks = (await db.agentTask.findMany({
    where: scope.level === "task"
      ? { id: scope.taskId ?? "__missing__", cityAdcode: scope.cityAdcode }
      : { investigationId: scope.investigationId ?? "__missing__", cityAdcode: scope.cityAdcode },
    include: {
      strategyPlan: {
        include: {
          tasks: {
            select: {
              id: true,
              strategyId: true,
              title: true,
              objective: true,
              hypothesisCode: true,
              status: true,
              successCriteria: true,
              evidenceIds: true,
            },
            orderBy: { orderIndex: "asc" },
          },
        },
      },
      decision: { select: { id: true, decisionType: true, recommendedCandidateId: true, evidenceIds: true } },
    },
    orderBy: { createdAt: "asc" },
  })) as unknown as TaskRow[];
  const taskIds = tasks.map((t) => t.id);
  const hypotheses = await db.investigationHypothesis.findMany({
    where: { taskId: { in: taskIds } },
    select: {
      id: true,
      taskId: true,
      code: true,
      statement: true,
      status: true,
      confidence: true,
      conclusion: true,
      supportingEvidenceIds: true,
      opposingEvidenceIds: true,
      verifiedAt: true,
    },
    orderBy: { code: "asc" },
  });
  const toolCalls = await db.agentToolCall.findMany({
    where: { taskId: { in: taskIds } },
    select: { id: true, taskId: true, strategyTaskId: true, tool: true, status: true, isSimulated: true, durationMs: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const evidence = await db.agentEvidence.findMany({
    where: { taskId: { in: taskIds } },
    select: {
      id: true,
      taskId: true,
      strategyPlanId: true,
      strategyTaskId: true,
      kind: true,
      label: true,
      source: true,
      datasetVersion: true,
      dataFingerprint: true,
      summary: true,
      params: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });
  const modelCalls = await db.strategyModelCall.findMany({
    where: { taskId: { in: taskIds } },
    select: { id: true, taskId: true, planId: true, purpose: true, status: true, accepted: true, inputTokens: true, outputTokens: true, latencyMs: true },
    orderBy: { createdAt: "asc" },
  });
  return { scope, tasks, hypotheses, toolCalls, evidence, modelCalls };
}

async function resolveScope(input: ReflectionScopeInput, cityAdcode: string) {
  if (input.taskId) {
    const task = await prisma.agentTask.findUnique({ where: { id: input.taskId }, select: { id: true, investigationId: true, cityAdcode: true } });
    if (!task) throw Errors.notFound("智能体任务");
    if (task.cityAdcode !== cityAdcode) throw Errors.forbidden("任务不属于当前城市");
    return {
      level: "task" as const,
      taskId: task.id,
      investigationId: task.investigationId,
      cityAdcode: task.cityAdcode,
      scopeKey: `task:${task.id}`,
      kind: input.kind ?? "task_complete",
    };
  }
  if (input.investigationId) {
    const inv = await prisma.investigation.findUnique({ where: { id: input.investigationId }, select: { id: true, cityAdcode: true } });
    if (!inv) throw Errors.notFound("投资调查");
    if (inv.cityAdcode !== cityAdcode) throw Errors.forbidden("调查不属于当前城市");
    return {
      level: "investigation" as const,
      taskId: null,
      investigationId: inv.id,
      cityAdcode: inv.cityAdcode,
      scopeKey: `investigation:${inv.id}`,
      kind: input.kind ?? "investigation_complete",
    };
  }
  throw Errors.invalid("必须提供 taskId 或 investigationId");
}

function evidenceSnapshot(facts: Facts) {
  const items = facts.evidence.map((e) => ({
    id: e.id,
    taskId: e.taskId,
    strategyPlanId: e.strategyPlanId,
    strategyTaskId: e.strategyTaskId,
    kind: e.kind,
    label: e.label,
    source: e.source,
    datasetVersion: e.datasetVersion,
    dataFingerprint: e.dataFingerprint,
    createdAt: e.createdAt.toISOString(),
  }));
  return {
    count: items.length,
    fingerprint: sha256(items),
    items,
    datasetVersions: [...new Set(facts.evidence.map((e) => e.datasetVersion).filter((v): v is string => Boolean(v)))].sort(),
    dataFingerprints: [...new Set(facts.evidence.map((e) => e.dataFingerprint).filter((v): v is string => Boolean(v)))].sort(),
  };
}

function finding(
  kind: "assumption" | "bias" | "scope_deviation" | "evidence_conflict" | "ineffective_task" | "data_gap",
  code: string,
  severity: "high" | "medium" | "low",
  statement: string,
  impact: string,
  suggestion: string,
  evidenceIds: string[] = [],
) {
  return { kind, code, severity, statement, impact, suggestion, source: "rule" as const, status: "proposed" as const, evidenceIds };
}

function buildFindings(facts: Facts, metrics: ReturnType<typeof computeMetrics>) {
  const out: ReturnType<typeof finding>[] = [];
  const quality = metrics.dataQuality;
  const qEvidence = quality.evidenceId ? [quality.evidenceId] : [];
  if (quality.status === "assessed" && quality.spatialRepresentativeness.sufficient === false) {
    out.push(
      finding(
        "data_gap",
        "DATA_INSUFFICIENT",
        "high",
        "现有数据质量评估判定数据不足以支撑推荐。",
        "候选筛选和投资建议可能建立在不足样本上。",
        "补充设施与需求 POI 数据，或在结论中明确数据不足并停止推荐。",
        qEvidence,
      ),
    );
  }
  const occ = quality.spatialRepresentativeness.occupancy500m;
  const top = quality.spatialRepresentativeness.topGridShare;
  if ((occ !== null && occ < 0.12) || (top !== null && top > 0.6)) {
    out.push(
      finding(
        "data_gap",
        "DATA_REPRESENTATIVENESS_LOW",
        "high",
        `需求 POI 空间代表性偏低（500m 格网占用 ${occ === null ? "unknown" : `${(occ * 100).toFixed(1)}%`}，头部集中 ${top === null ? "unknown" : `${(top * 100).toFixed(0)}%`}）。`,
        "POI 密度可能高估局部需求，不能直接当作全城真实需求。",
        "补充未覆盖区域的数据采集，并在策略结论中标注空间偏置风险。",
        qEvidence,
      ),
    );
  }
  if (quality.categoryCompleteness.ratio !== null && quality.categoryCompleteness.ratio < 0.5) {
    out.push(
      finding(
        "data_gap",
        "DATA_CATEGORY_COMPLETENESS_LOW",
        "medium",
        `需求类别完整度 ${(quality.categoryCompleteness.ratio * 100).toFixed(0)}%，低于 50%。`,
        "部分需求类别没有样本，需求结构判断可能不完整。",
        "补齐缺失类别的 POI；不要把类别完整度当作空间代表性。",
        qEvidence,
      ),
    );
  }
  if (metrics.toolCalls.totalToolCalls >= 1 && metrics.toolCalls.toolSuccessRate !== null && metrics.toolCalls.toolSuccessRate < 0.8) {
    out.push(
      finding(
        "ineffective_task",
        "TOOL_FAILURE_RATE_HIGH",
        "high",
        `工具调用失败率 ${((1 - metrics.toolCalls.toolSuccessRate) * 100).toFixed(0)}%（${metrics.toolCalls.failedToolCalls}/${metrics.toolCalls.totalToolCalls}），高于 20% 阈值。`,
        "关键调查步骤可能未获得真实证据，后续结论可信度下降。",
        "检查失败工具的参数、数据源与超时；失败工具不得产生成功证据。",
      ),
    );
  }
  if (metrics.taskExecution.totalTasks > 0 && metrics.taskExecution.completedTasks < metrics.taskExecution.totalTasks) {
    out.push(
      finding(
        "ineffective_task",
        "STRATEGY_TASKS_INCOMPLETE",
        metrics.taskExecution.failedTasks > 0 ? "high" : "medium",
        `策略任务完成 ${metrics.taskExecution.completedTasks}/${metrics.taskExecution.totalTasks}，失败 ${metrics.taskExecution.failedTasks}，跳过 ${metrics.taskExecution.skippedTasks}。`,
        "未完成的策略任务会留下未验证的假设或未覆盖的调查目标。",
        "查看失败/跳过任务的原因，必要时重试或补充调查；不要将未完成任务视为已完成。",
      ),
    );
  }
  if (metrics.hypotheses.pendingHypotheses > 0) {
    out.push(
      finding(
        "assumption",
        "HYPOTHESIS_UNVERIFIED",
        "medium",
        `仍有 ${metrics.hypotheses.pendingHypotheses} 个假设处于 pending，未获得支持/否定/证据不足结论。`,
        "决策可能依赖尚未验证的假设。",
        "补充验证工具或明确将假设标记为 inconclusive，不得把未验证假设写成事实。",
      ),
    );
  }
  if (metrics.toolCalls.totalToolCalls > 0 && metrics.evidence.totalEvidence > 0) {
    const toolWithout = facts.toolCalls.filter((c) => c.strategyTaskId === null && !c.isSimulated && c.tool !== "model_risk_review");
    if (toolWithout.length > 0) {
      out.push(
        finding(
          "scope_deviation",
          "TOOL_WITHOUT_STRATEGY_TASK",
          "medium",
          `${toolWithout.length} 次工具调用没有 strategyTaskId 关联。`,
          "无法准确回答这些工具调用服务于哪项策略任务；历史记录可能是 NULL。",
          "新执行路径必须写入 strategyTaskId；历史 NULL 保持兼容，不猜测回填。",
        ),
      );
    }
    const evidenceWithout = facts.evidence.filter((e) => e.strategyTaskId === null);
    if (evidenceWithout.length > 0) {
      out.push(
        finding(
          "scope_deviation",
          "EVIDENCE_WITHOUT_STRATEGY_TASK",
          "medium",
          `${evidenceWithout.length} 条证据没有 strategyTaskId 关联。`,
          "证据只能通过 taskId/toolCallId 间接定位，无法精确归因到策略任务。",
          "新工具执行路径必须写入策略任务关联；历史 NULL 不猜测回填。",
          evidenceWithout.map((e) => e.id).slice(0, 50),
        ),
      );
    }
  }
  if (metrics.cost.budgetUsage.exhausted) {
    out.push(
      finding(
        "ineffective_task",
        "BUDGET_EXHAUSTED",
        "high",
        "调查预算已耗尽（模型/工具/时间至少一项达到配置上限）。",
        "调查可能在未完成全部目标时提前停止。",
        "复核预算配置与任务范围；如业务需要，经确认后新建调查，不修改历史记录。",
      ),
    );
  }
  for (const [index, item] of metrics.goalCoverage.items.entries()) {
    if (item.status === "uncovered") {
      out.push(
        finding(
          "scope_deviation",
          `FOCUS_ITEM_UNCOVERED_${index + 1}`,
          "medium",
          `调查目标未覆盖：${item.focus}`,
          item.reason,
          "补充对应策略任务或明确该目标不在本次调查范围内。",
        ),
      );
    } else if (item.status === "unknown") {
      out.push(
        finding(
          "scope_deviation",
          `FOCUS_ITEM_UNKNOWN_${index + 1}`,
          "low",
          `调查目标覆盖无法确定：${item.focus}`,
          item.reason,
          "保留 unknown，不猜测覆盖状态；后续阶段可补充可计算的目标映射。",
        ),
      );
    }
  }
  return out;
}

export interface ReflectionDto {
  id: string;
  investigationId: string | null;
  taskId: string | null;
  cityAdcode: string;
  scopeKey: string;
  kind: string;
  engine: string;
  version: number;
  supersedesId: string | null;
  status: string;
  metrics: unknown;
  assumptionSummary: unknown;
  aiAnalysis: unknown;
  aiModelCallId: string | null;
  validation: unknown;
  evidenceSnapshot: unknown;
  inputSnapshot: unknown;
  inputFingerprint: string | null;
  structuredResult: unknown;
  rawModelOutput: string | null;
  modelConfigId: string | null;
  modelProvider: string | null;
  modelName: string | null;
  promptVersion: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
  validationStatus: string | null;
  validationErrors: unknown;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  confirmedById: string | null;
  inputHash: string;
  createdAt: string;
  updatedAt: string;
  findings: Array<{
    id: string;
    kind: string;
    code: string;
    severity: string;
    statement: string;
    evidenceIds: string[];
    relatedEvidenceIds: string[];
    impact: string;
    suggestion: string;
    source: string;
    status: string;
    modelCallId: string | null;
    title: string | null;
    description: string | null;
    relatedTaskIds: string[];
    relatedHypothesisCodes: string[];
    relatedDecisionRevisionIds: string[];
    factualBasis: string | null;
    confidence: string | null;
    limitation: string | null;
    createdAt: string;
  }>;
}

export function toReflectionDto(row: {
  id: string;
  investigationId: string | null;
  taskId: string | null;
  cityAdcode: string;
  scopeKey: string;
  kind: string;
  engine: string;
  version: number;
  supersedesId: string | null;
  status: string;
  metrics: unknown;
  assumptionSummary: unknown;
  aiAnalysis: unknown;
  aiModelCallId: string | null;
  validation: unknown;
  evidenceSnapshot: unknown;
  inputSnapshot: unknown;
  inputFingerprint: string | null;
  structuredResult: unknown;
  rawModelOutput: string | null;
  modelConfigId: string | null;
  modelProvider: string | null;
  modelName: string | null;
  promptVersion: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
  validationStatus: string | null;
  validationErrors: unknown;
  errorMessage: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  confirmedById: string | null;
  inputHash: string;
  createdAt: Date;
  updatedAt: Date;
  findings: Array<{
    id: string;
    kind: string;
    code: string;
    severity: string;
    statement: string;
    evidenceIds: unknown;
    impact: string;
    suggestion: string;
    source: string;
    status: string;
    modelCallId: string | null;
    title: string | null;
    description: string | null;
    relatedTaskIds: unknown;
    relatedHypothesisCodes: unknown;
    relatedDecisionRevisionIds: unknown;
    factualBasis: string | null;
    confidence: string | null;
    limitation: string | null;
    createdAt: Date;
  }>;
}): ReflectionDto {
  return {
    id: row.id,
    investigationId: row.investigationId,
    taskId: row.taskId,
    cityAdcode: row.cityAdcode,
    scopeKey: row.scopeKey,
    kind: row.kind,
    engine: row.engine,
    version: row.version,
    supersedesId: row.supersedesId,
    status: row.status,
    metrics: row.metrics,
    assumptionSummary: row.assumptionSummary,
    aiAnalysis: row.aiAnalysis,
    aiModelCallId: row.aiModelCallId,
    validation: row.validation,
    evidenceSnapshot: row.evidenceSnapshot,
    inputSnapshot: row.inputSnapshot,
    inputFingerprint: row.inputFingerprint,
    structuredResult: row.structuredResult,
    rawModelOutput: row.rawModelOutput,
    modelConfigId: row.modelConfigId,
    modelProvider: row.modelProvider,
    modelName: row.modelName,
    promptVersion: row.promptVersion,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    latencyMs: row.latencyMs,
    validationStatus: row.validationStatus,
    validationErrors: row.validationErrors,
    errorMessage: row.errorMessage,
    startedAt: isoOrNull(row.startedAt),
    finishedAt: isoOrNull(row.finishedAt),
    confirmedById: row.confirmedById,
    inputHash: row.inputHash,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    findings: row.findings.map((f) => ({
      id: f.id,
      kind: f.kind,
      code: f.code,
      severity: f.severity,
      statement: f.statement,
      evidenceIds: asStringArray(f.evidenceIds),
      relatedEvidenceIds: asStringArray(f.evidenceIds),
      impact: f.impact,
      suggestion: f.suggestion,
      source: f.source,
      status: f.status,
      modelCallId: f.modelCallId,
      title: f.title,
      description: f.description,
      relatedTaskIds: asStringArray(f.relatedTaskIds),
      relatedHypothesisCodes: asStringArray(f.relatedHypothesisCodes),
      relatedDecisionRevisionIds: asStringArray(f.relatedDecisionRevisionIds),
      factualBasis: f.factualBasis,
      confidence: f.confidence,
      limitation: f.limitation,
      createdAt: f.createdAt.toISOString(),
    })),
  };
}

export async function generateDeterministicReflection(input: ReflectionScopeInput) {
  const resolved = await resolveScope(input, input.cityAdcode);
  return prisma.$transaction(async (tx) => {
    // 串行化同一复盘对象的版本生成；唯一约束兜底。
    if (resolved.level === "task") {
      await tx.$queryRaw`SELECT "id" FROM "AgentTask" WHERE "id" = ${resolved.taskId} FOR UPDATE`;
    } else {
      await tx.$queryRaw`SELECT "id" FROM "Investigation" WHERE "id" = ${resolved.investigationId} FOR UPDATE`;
    }

    const scope = {
      level: resolved.level,
      taskId: resolved.taskId,
      investigationId: resolved.investigationId,
      cityAdcode: resolved.cityAdcode,
      scopeKey: resolved.scopeKey,
    };
    const facts = await loadFacts(tx, scope);
    if (facts.tasks.length === 0) throw Errors.notFound("复盘范围没有智能体任务");
    const metrics = computeMetrics(facts);
    const snapshot = evidenceSnapshot(facts);
    const findings = buildFindings(facts, metrics);
    const inputHash = sha256({
      scopeKey: resolved.scopeKey,
      kind: resolved.kind,
      metrics,
      assumptionSummary: metrics.assumptionSummary,
      evidenceFingerprint: snapshot.fingerprint,
      findings: findings.map((f) => ({ code: f.code, statement: f.statement, evidenceIds: f.evidenceIds })),
    });

    const existing = await tx.strategyReflection.findUnique({
      where: { scopeKey_kind_inputHash: { scopeKey: resolved.scopeKey, kind: resolved.kind, inputHash } },
      include: { findings: { orderBy: { code: "asc" } } },
    });
    if (existing) {
      return { reflection: toReflectionDto(existing), created: false };
    }

    const latest = await tx.strategyReflection.findFirst({
      where: { scopeKey: resolved.scopeKey, kind: resolved.kind },
      orderBy: { version: "desc" },
    });
    const version = (latest?.version ?? 0) + 1;
    const validation = {
      deterministic: true,
      aiInvolved: false,
      missingData: [
        ...(metrics.cost.inputTokensStatus === "unknown" ? ["inputTokens"] : []),
        ...(metrics.cost.outputTokensStatus === "unknown" ? ["outputTokens"] : []),
        ...(metrics.dataQuality.timeliness.status === "unknown" ? ["dataUpdatedAt"] : []),
        ...(metrics.dataQuality.coverageRange.status === "unknown" ? ["coverageRangeDenominator"] : []),
      ],
      checks: [
        { code: "evidenceBelongsToTaskAndCity", passed: true, detail: "证据 ID 已按 taskId + cityAdcode 校验" },
        { code: "versionServerGenerated", passed: true, detail: `version=${version}` },
        { code: "aiFieldsEmpty", passed: true, detail: "aiAnalysis/aiModelCallId 保持空值" },
      ],
      inputHash,
    };

    const created = await tx.strategyReflection.create({
      data: {
        investigationId: resolved.investigationId,
        taskId: resolved.taskId,
        cityAdcode: resolved.cityAdcode,
        scopeKey: resolved.scopeKey,
        kind: resolved.kind,
        version,
        supersedesId: latest?.id ?? null,
        status: "draft",
        metrics: metrics as unknown as Prisma.InputJsonValue,
        assumptionSummary: metrics.assumptionSummary as unknown as Prisma.InputJsonValue,
        validation: validation as unknown as Prisma.InputJsonValue,
        evidenceSnapshot: snapshot as unknown as Prisma.InputJsonValue,
        inputHash,
      },
      include: { findings: { orderBy: { code: "asc" } } },
    });

    if (findings.length > 0) {
      await tx.reflectionFinding.createMany({
        data: findings.map((f) => ({
          reflectionId: created.id,
          kind: f.kind,
          code: f.code,
          severity: f.severity,
          statement: f.statement,
          evidenceIds: f.evidenceIds as unknown as Prisma.InputJsonValue,
          impact: f.impact,
          suggestion: f.suggestion,
          source: "rule",
          status: "proposed",
        })),
      });
    }
    if (latest) {
      await tx.strategyReflection.update({ where: { id: latest.id }, data: { status: "superseded" } });
    }
    const full = await tx.strategyReflection.findUniqueOrThrow({
      where: { id: created.id },
      include: { findings: { orderBy: { code: "asc" } } },
    });
    return { reflection: toReflectionDto(full), created: true };
  });
}

export async function getLatestReflection(scope: { taskId?: string; investigationId?: string; cityAdcode: string; engine?: "deterministic" | "ai" }) {
  let resolved: { scopeKey: string; cityAdcode: string };
  if (scope.taskId) {
    const task = await prisma.agentTask.findUnique({ where: { id: scope.taskId }, select: { cityAdcode: true } });
    if (!task) throw Errors.notFound("智能体任务");
    if (task.cityAdcode !== scope.cityAdcode) throw Errors.forbidden("任务不属于当前城市");
    resolved = { scopeKey: `task:${scope.taskId}`, cityAdcode: task.cityAdcode };
  } else if (scope.investigationId) {
    const inv = await prisma.investigation.findUnique({ where: { id: scope.investigationId }, select: { cityAdcode: true } });
    if (!inv) throw Errors.notFound("投资调查");
    if (inv.cityAdcode !== scope.cityAdcode) throw Errors.forbidden("调查不属于当前城市");
    resolved = { scopeKey: `investigation:${scope.investigationId}`, cityAdcode: inv.cityAdcode };
  } else {
    throw Errors.invalid("必须提供 taskId 或 investigationId");
  }
  const rows = await prisma.strategyReflection.findMany({
    where: { scopeKey: resolved.scopeKey, ...(scope.engine ? { engine: scope.engine } : {}) },
    include: { findings: { orderBy: { code: "asc" } } },
    orderBy: [{ version: "desc" }, { createdAt: "desc" }],
    take: 1,
  });
  return rows[0] ? toReflectionDto(rows[0]) : null;
}

export async function listReflectionVersions(scope: { taskId?: string; investigationId?: string; cityAdcode: string; engine?: "deterministic" | "ai" }) {
  const latest = await getLatestReflection(scope);
  const scopeKey = scope.taskId ? `task:${scope.taskId}` : `investigation:${scope.investigationId}`;
  const rows = await prisma.strategyReflection.findMany({
    where: { scopeKey, ...(scope.engine ? { engine: scope.engine } : {}) },
    select: { id: true, version: true, status: true, kind: true, supersedesId: true, inputHash: true, createdAt: true },
    orderBy: { version: "asc" },
  });
  return { latest: latest ? { id: latest.id, version: latest.version, status: latest.status } : null, versions: rows };
}

export async function getDeterministicEvaluation(taskId: string, cityAdcode: string) {
  const task = await prisma.agentTask.findUnique({ where: { id: taskId }, select: { id: true, cityAdcode: true } });
  if (!task) throw Errors.notFound("智能体任务");
  if (task.cityAdcode !== cityAdcode) throw Errors.forbidden("任务不属于当前城市");
  const facts = await loadFacts(prisma, {
    level: "task",
    taskId,
    investigationId: null,
    cityAdcode,
    scopeKey: `task:${taskId}`,
  });
  if (facts.tasks.length === 0) throw Errors.notFound("智能体任务");
  return computeMetrics(facts);
}
