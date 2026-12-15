import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { readRuleVersions, type TaskRuleVersions } from "@/lib/ai-agent/rule-versions";
import type { RiskAssessment } from "@/services/strategy-engine";

/**
 * V2.9 策略决策引擎读取层：只读查询，所有入口都校验任务归属城市。
 * 前端不能通过这些接口修改调查结果（写操作只发生在服务端引擎）。
 */

export interface StrategyTaskDto {
  id: string;
  strategyId: string;
  /// investigation | synthesis | validation | review
  taskType: string;
  title: string;
  objective: string;
  hypothesisCode: string | null;
  requiredTools: string[];
  dependencies: string[];
  priority: number;
  status: string;
  /// rule | model（任务由谁提出）
  proposedBy: string;
  rationale: string | null;
  modelCallId: string | null;
  adjustmentId: string | null;
  successCriteria: string[];
  stopConditions: string[];
  evidenceIds: string[];
  round: number;
  summary: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
}

export interface HypothesisDto {
  id: string;
  code: string;
  statement: string;
  source: string;
  rationale: string | null;
  relatedHypothesisIds: string[];
  priority: number;
  modelCallId: string | null;
  verificationCriteria: string[];
  toolsPlanned: string[];
  toolsExecuted: string[];
  supportingEvidenceIds: string[];
  opposingEvidenceIds: string[];
  status: string;
  conclusion: string | null;
  confidence: string;
  unresolved: string[];
  verifiedAt: string | null;
  createdAt: string;
}

export interface AdjustmentDto {
  id: string;
  round: number;
  trigger: string;
  /// rule | model | human
  source: string;
  /// strategy_change | tool_invocation
  eventType: string;
  /// approved | rejected | executed | failed
  status: string;
  reason: string;
  beforePlan: unknown;
  afterPlan: unknown;
  validationResult: unknown;
  executionResult: unknown;
  triggerEvidenceIds: string[];
  modelCallId: string | null;
  toolCallId: string | null;
  modelCall: boolean;
  createdAt: string;
}

export interface StrategyModelCallDto {
  id: string;
  purpose: string;
  round: number;
  modelConfigId: string;
  inputSummary: unknown;
  rawOutput: string;
  parsedOutput: unknown;
  validationResult: unknown;
  status: string;
  accepted: boolean;
  errorMessage: string | null;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  createdAt: string;
}

export interface StrategyChallengeDto {
  summary: string;
  items: Array<{
    challenge: string;
    relatedHypothesisCodes: string[];
    validSupportingEvidenceIds: string[];
    validOpposingEvidenceIds: string[];
    missingEvidence: string[];
    severity: "high" | "medium" | "low";
    suggestedAction: string;
  }>;
  rejected: Array<{ challenge: string; reason: string }>;
  highSeverityCount: number;
  modelCallId: string | null;
}

export interface StrategyEvidenceDto {
  id: string;
  kind: string;
  label: string;
  source: string;
  sourceId: string | null;
  toolCallId: string | null;
  strategyTaskId: string | null;
  algorithmVersion: string | null;
  /// attributed / not_used / inconclusive / unattributable / pending / legacy_unknown
  attributionStatus: string;
  createdAt: string;
}

export interface StrategyProgressDto {
  total: number;
  completed: number;
  running: number;
  pending: number;
  failed: number;
  blocked: number;
  skipped: number;
  percent: number;
}

export interface StrategyPlanDto {
  id: string;
  taskId: string;
  investigationId: string | null;
  cityAdcode: string;
  goal: string;
  scope: Record<string, unknown>;
  constraints: Record<string, unknown>;
  focus: string[];
  stopConditions: string[];
  expectedOutputs: string[];
  status: string;
  round: number;
  maxRounds: number;
  maxToolCalls: number;
  timeBudgetMs: number;
  source: string;
  /// deterministic | model_tools
  driver: string;
  modelConfigId: string | null;
  modelCalls: { strategy: number; hypothesis: number; adjustment: number; challenge: number; total: number };
  modelBudgets: { strategy: number; hypothesis: number; adjustment: number; challenge: number };
  modelTokens: { input: number; output: number };
  modelTimeoutMs: number;
  summary: string | null;
  blockedReason: string | null;
  /// 本任务实际记录的规则版本；历史计划未记录时为 null（不猜测）
  ruleVersions: TaskRuleVersions | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface StrategyDecisionDto {
  id: string;
  decisionType: string;
  recommendedCandidateId: string | null;
  rationale: string;
  conditions: string[];
  nextActions: string[];
  confidence: string | null;
  evidenceIds: string[];
  counterQuestions: string[];
  riskAssessment: RiskAssessment | null;
  uncertainty: unknown;
  modelNarrative: string | null;
  challengeReview: StrategyChallengeDto | null;
  createdAt: string;
}

export interface StrategyTraceEventDto {
  /// 稳定事件标识：优先使用真实记录 ID；需求事件使用 taskId
  id: string;
  at: string;
  kind: "requirement" | "plan" | "task" | "tool" | "evidence" | "hypothesis" | "adjustment" | "challenge" | "decision";
  /// 真实引用类型与 ID（前端据此区分“建议 / 校验 / 执行 / 证据”）
  refType: "task" | "plan" | "tool" | "evidence" | "hypothesis" | "adjustment" | "decision";
  refId: string | null;
  title: string;
  detail: string;
  status: string | null;
  evidenceIds: string[];
}

export interface StrategyDetailDto {
  plan: StrategyPlanDto;
  progress: StrategyProgressDto;
  tasks: StrategyTaskDto[];
  hypotheses: HypothesisDto[];
  adjustments: AdjustmentDto[];
  modelCalls: StrategyModelCallDto[];
  evidence: StrategyEvidenceDto[];
  decision: StrategyDecisionDto | null;
  trace: StrategyTraceEventDto[];
}

async function loadPlan(taskId: string, cityAdcode?: string) {
  const task = await prisma.agentTask.findUnique({ where: { id: taskId }, select: { id: true, cityAdcode: true } });
  if (!task) throw Errors.notFound("智能体任务");
  if (cityAdcode && task.cityAdcode !== cityAdcode) throw Errors.forbidden("任务不属于当前城市");
  const plan = await prisma.strategyPlan.findUnique({
    where: { taskId },
    include: {
      tasks: { orderBy: { orderIndex: "asc" } },
      hypotheses: { orderBy: { code: "asc" } },
      adjustments: { orderBy: { createdAt: "asc" } },
      modelCalls: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!plan) throw Errors.notFound("策略计划");
  return plan;
}

function toTaskDto(t: {
  id: string;
  strategyId: string;
  /// investigation | synthesis | validation | review
  taskType: string;
  title: string;
  objective: string;
  hypothesisCode: string | null;
  requiredTools: unknown;
  dependencies: unknown;
  priority: number;
  status: string;
  proposedBy: string;
  rationale: string | null;
  modelCallId: string | null;
  adjustmentId: string | null;
  successCriteria: unknown;
  stopConditions: unknown;
  evidenceIds: unknown;
  round: number;
  summary: string | null;
  error: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
}): StrategyTaskDto {
  const start = t.startedAt?.getTime() ?? null;
  const end = t.finishedAt?.getTime() ?? null;
  return {
    id: t.id,
    strategyId: t.strategyId,
    taskType: t.taskType,
    title: t.title,
    objective: t.objective,
    hypothesisCode: t.hypothesisCode,
    requiredTools: (t.requiredTools as string[]) ?? [],
    dependencies: (t.dependencies as string[]) ?? [],
    priority: t.priority,
    status: t.status,
    proposedBy: t.proposedBy,
    rationale: t.rationale,
    modelCallId: t.modelCallId,
    adjustmentId: t.adjustmentId,
    successCriteria: (t.successCriteria as string[]) ?? [],
    stopConditions: (t.stopConditions as string[]) ?? [],
    evidenceIds: (t.evidenceIds as string[] | null) ?? [],
    round: t.round,
    summary: t.summary,
    error: t.error,
    startedAt: t.startedAt?.toISOString() ?? null,
    finishedAt: t.finishedAt?.toISOString() ?? null,
    durationMs: start !== null && end !== null ? end - start : null,
  };
}

function toHypothesisDto(h: {
  id: string;
  code: string;
  statement: string;
  source: string;
  rationale: string | null;
  relatedHypothesisIds: unknown;
  priority: number;
  modelCallId: string | null;
  verificationCriteria: unknown;
  toolsPlanned: unknown;
  toolsExecuted: unknown;
  supportingEvidenceIds: unknown;
  opposingEvidenceIds: unknown;
  status: string;
  conclusion: string | null;
  confidence: string;
  unresolved: unknown;
  verifiedAt: Date | null;
  createdAt: Date;
}): HypothesisDto {
  return {
    id: h.id,
    code: h.code,
    statement: h.statement,
    source: h.source,
    rationale: h.rationale,
    relatedHypothesisIds: (h.relatedHypothesisIds as string[] | null) ?? [],
    priority: h.priority,
    modelCallId: h.modelCallId,
    verificationCriteria: (h.verificationCriteria as string[]) ?? [],
    toolsPlanned: (h.toolsPlanned as string[]) ?? [],
    toolsExecuted: (h.toolsExecuted as string[] | null) ?? [],
    supportingEvidenceIds: (h.supportingEvidenceIds as string[] | null) ?? [],
    opposingEvidenceIds: (h.opposingEvidenceIds as string[] | null) ?? [],
    status: h.status,
    conclusion: h.conclusion,
    confidence: h.confidence,
    unresolved: (h.unresolved as string[] | null) ?? [],
    verifiedAt: h.verifiedAt?.toISOString() ?? null,
    createdAt: h.createdAt.toISOString(),
  };
}

function progressOf(tasks: StrategyTaskDto[]): StrategyProgressDto {
  const count = (s: string) => tasks.filter((t) => t.status === s).length;
  const total = tasks.length;
  const settled = count("completed") + count("failed") + count("skipped") + count("blocked");
  return {
    total,
    completed: count("completed"),
    running: count("running"),
    pending: count("pending"),
    failed: count("failed"),
    blocked: count("blocked"),
    skipped: count("skipped"),
    percent: total === 0 ? 0 : Math.round((settled / total) * 100),
  };
}

async function decisionDto(taskId: string): Promise<StrategyDecisionDto | null> {
  const d = await prisma.agentDecision.findUnique({ where: { taskId } });
  if (!d) return null;
  const risk = (d.riskAssessment ?? null) as RiskAssessment | null;
  return {
    id: d.id,
    decisionType: d.decisionType,
    recommendedCandidateId: d.recommendedCandidateId,
    rationale: d.rationale,
    conditions: (d.conditions as string[] | null) ?? [],
    nextActions: (d.nextActions as string[] | null) ?? [],
    confidence: d.confidence,
    evidenceIds: (d.evidenceIds as string[]) ?? [],
    counterQuestions: (d.counterQuestions as string[] | null) ?? [],
    riskAssessment: risk,
    uncertainty: d.uncertainty,
    modelNarrative: d.modelNarrative,
    challengeReview: (d.challengeReview as unknown as StrategyChallengeDto | null) ?? null,
    createdAt: d.createdAt.toISOString(),
  };
}

function toAdjustmentDto(a: {
  id: string;
  round: number;
  trigger: string;
  source: string;
  eventType: string;
  status: string;
  reason: string;
  beforePlan: unknown;
  afterPlan: unknown;
  validationResult: unknown;
  executionResult: unknown;
  triggerEvidenceIds: unknown;
  modelCallId: string | null;
  toolCallId: string | null;
  modelCall: boolean;
  createdAt: Date;
}): AdjustmentDto {
  return {
    id: a.id,
    round: a.round,
    trigger: a.trigger,
    source: a.source,
    eventType: a.eventType,
    status: a.status,
    reason: a.reason,
    beforePlan: a.beforePlan,
    afterPlan: a.afterPlan,
    validationResult: a.validationResult,
    executionResult: a.executionResult,
    triggerEvidenceIds: (a.triggerEvidenceIds as string[] | null) ?? [],
    modelCallId: a.modelCallId,
    toolCallId: a.toolCallId,
    modelCall: a.modelCall,
    createdAt: a.createdAt.toISOString(),
  };
}

function toModelCallDto(m: {
  id: string;
  purpose: string;
  round: number;
  modelConfigId: string;
  inputSummary: unknown;
  rawOutput: string;
  parsedOutput: unknown;
  validationResult: unknown;
  status: string;
  accepted: boolean;
  errorMessage: string | null;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  createdAt: Date;
}): StrategyModelCallDto {
  return {
    id: m.id,
    purpose: m.purpose,
    round: m.round,
    modelConfigId: m.modelConfigId,
    inputSummary: m.inputSummary,
    rawOutput: m.rawOutput.length > 8000 ? `${m.rawOutput.slice(0, 8000)}…` : m.rawOutput,
    parsedOutput: m.parsedOutput,
    validationResult: m.validationResult,
    status: m.status,
    accepted: m.accepted,
    errorMessage: m.errorMessage,
    inputTokens: m.inputTokens,
    outputTokens: m.outputTokens,
    latencyMs: m.latencyMs,
    createdAt: m.createdAt.toISOString(),
  };
}

const HYPOTHESIS_STATUS_TEXT: Record<string, string> = {
  supported: "成立",
  rejected: "否定",
  inconclusive: "证据不足",
  pending: "待验证",
};

const DECISION_TYPE_TEXT: Record<string, string> = {
  recommended: "推荐",
  conditional: "有条件推荐",
  further_investigation: "需补充调查",
  not_recommended: "不推荐",
  insufficient_data: "数据不足",
};

const ADJUSTMENT_TRIGGER_TEXT: Record<string, string> = {
  hypothesis_rejected: "假设被否定",
  metric_threshold: "指标越过阈值",
  evidence_gap: "证据缺口",
  budget_pressure: "预算压力",
  model_suggestion: "模型建议",
  tool_invocation: "工具调用",
};

function readableGoalText(goal: string): string {
  const words: Record<string, string> = {
    residential: "住宅",
    office: "办公",
    mall: "商业",
    mixed: "混合",
    transport: "交通枢纽",
    education: "教育",
    consumption: "消费",
  };
  return goal.replace(/\b(residential|office|mall|mixed|transport|education|consumption)\b/g, (word) => words[word] ?? word);
}

function buildTrace(args: {
  taskId: string;
  requirement: { rawInput: string | null; createdAt: Date } | null;
  plan: { id: string; createdAt: Date; goal: string; status: string; blockedReason: string | null };
  tasks: StrategyTaskDto[];
  hypotheses: HypothesisDto[];
  adjustments: AdjustmentDto[];
  toolCalls: Array<{ id: string; tool: string; status: string; resultSummary: string; errorMessage: string | null; createdAt: Date; source: string }>;
  evidence: StrategyEvidenceDto[];
  decision: StrategyDecisionDto | null;
}): StrategyTraceEventDto[] {
  const events: StrategyTraceEventDto[] = [];

  // 需求是任务级真实记录；没有 rawInput 就不生成该事件（不构造）
  if (args.requirement?.rawInput) {
    events.push({
      id: `requirement:${args.taskId}`,
      at: args.requirement.createdAt.toISOString(),
      kind: "requirement",
      refType: "task",
      refId: args.taskId,
      title: "需求理解与确认",
      detail: args.requirement.rawInput.slice(0, 300),
      status: "confirmed",
      evidenceIds: [],
    });
  }

  events.push({
    id: `plan:${args.plan.id}`,
    at: args.plan.createdAt.toISOString(),
    kind: "plan",
    refType: "plan",
    refId: args.plan.id,
    title: "调查计划生成",
    detail: `调查目标：${readableGoalText(args.plan.goal)}`,
    status: args.plan.status,
    evidenceIds: [],
  });

  for (const t of args.tasks) {
    const at = t.startedAt ?? t.finishedAt ?? args.plan.createdAt.toISOString();
    events.push({
      id: `task:${t.id}`,
      at,
      kind: "task",
      refType: "task",
      refId: t.id,
      title: `${t.strategyId} ${t.title}`,
      detail: t.summary ?? t.error ?? t.objective,
      status: t.status,
      evidenceIds: t.evidenceIds,
    });
  }

  for (const c of args.toolCalls) {
    events.push({
      id: `tool:${c.id}`,
      at: c.createdAt.toISOString(),
      kind: "tool",
      refType: "tool",
      refId: c.id,
      title: `工具 ${c.tool}`,
      detail: c.resultSummary || c.errorMessage || "无结果摘要",
      status: c.status,
      evidenceIds: [],
    });
  }

  for (const e of args.evidence) {
    events.push({
      id: `evidence:${e.id}`,
      at: e.createdAt,
      kind: "evidence",
      refType: "evidence",
      refId: e.id,
      title: `证据：${e.label}`,
      detail: `${e.source}${e.sourceId ? ` · ${e.sourceId}` : ""} · ${e.kind}${e.algorithmVersion ? ` · ${e.algorithmVersion}` : ""}`,
      status: e.attributionStatus,
      evidenceIds: [e.id],
    });
  }

  for (const h of args.hypotheses) {
    events.push({
      id: `hypothesis-created:${h.id}`,
      at: h.createdAt,
      kind: "hypothesis",
      refType: "hypothesis",
      refId: h.id,
      title: `建立假设 ${h.code}`,
      detail: h.statement,
      status: "pending",
      evidenceIds: [],
    });
    if (!h.verifiedAt) continue;
    events.push({
      id: `hypothesis-verdict:${h.id}`,
      at: h.verifiedAt,
      kind: "hypothesis",
      refType: "hypothesis",
      refId: h.id,
      title: `假设 ${h.code}：${HYPOTHESIS_STATUS_TEXT[h.status] ?? h.status}`,
      detail: h.conclusion ?? h.statement,
      status: h.status,
      evidenceIds: [...h.supportingEvidenceIds, ...h.opposingEvidenceIds],
    });
  }

  for (const a of args.adjustments) {
    const isToolInvocation = a.eventType === "tool_invocation";
    events.push({
      id: `adjustment:${a.id}`,
      at: a.createdAt,
      kind: "adjustment",
      refType: "adjustment",
      refId: a.id,
      title: isToolInvocation
        ? `工具调用建议（${a.source === "model" ? "AI 建议" : a.source === "human" ? "人工" : "规则"}）`
        : `${a.source === "model" ? "AI 策略调整建议" : a.source === "human" ? "人工策略调整" : "规则策略调整"}（${ADJUSTMENT_TRIGGER_TEXT[a.trigger] ?? a.trigger}）`,
      detail: a.status === "rejected" ? `${a.reason}（服务端拒绝，未执行）` : a.reason,
      status: a.status,
      evidenceIds: a.triggerEvidenceIds,
    });
  }

  // 反向复核记录随最终决策一起持久化；没有独立时间戳，使用决策记录时间并明确写在标题里
  if (args.decision?.challengeReview) {
    events.push({
      id: `challenge:${args.decision.id}`,
      at: args.decision.createdAt,
      kind: "challenge",
      refType: "decision",
      refId: args.decision.id,
      title: `风险质疑（决策前复核，${args.decision.challengeReview.items.length} 条）`,
      detail: args.decision.challengeReview.summary,
      status: args.decision.challengeReview.highSeverityCount > 0 ? "high_severity" : "reviewed",
      evidenceIds: args.decision.challengeReview.items.flatMap((c) => [...c.validSupportingEvidenceIds, ...c.validOpposingEvidenceIds]),
    });
  }

  if (args.decision) {
    events.push({
      id: `decision:${args.decision.id}`,
      at: args.decision.createdAt,
      kind: "decision",
      refType: "decision",
      refId: args.decision.id,
      title: `最终决策：${DECISION_TYPE_TEXT[args.decision.decisionType] ?? args.decision.decisionType}`,
      detail: args.decision.rationale,
      status: args.decision.decisionType,
      evidenceIds: args.decision.evidenceIds,
    });
  }
  return events.sort((a, b) => a.at.localeCompare(b.at));
}

export async function getStrategyDetail(taskId: string, cityAdcode?: string): Promise<StrategyDetailDto> {
  const plan = await loadPlan(taskId, cityAdcode);
  const tasks = plan.tasks.map(toTaskDto);
  const hypotheses = plan.hypotheses.map(toHypothesisDto);
  const adjustments: AdjustmentDto[] = plan.adjustments.map(toAdjustmentDto);
  const modelCalls: StrategyModelCallDto[] = plan.modelCalls.map(toModelCallDto);
  const decision = await decisionDto(taskId);
  const toolCalls = await prisma.agentToolCall.findMany({
    where: { taskId, tool: { not: "model_risk_review" } },
    orderBy: { createdAt: "asc" },
    select: { id: true, tool: true, status: true, resultSummary: true, errorMessage: true, createdAt: true, source: true },
  });
  const task = await prisma.agentTask.findUnique({
    where: { id: taskId },
    select: { id: true, rawInput: true, createdAt: true },
  });
  const evidenceRows = await prisma.agentEvidence.findMany({
    where: { taskId },
    orderBy: { createdAt: "asc" },
    take: 400,
    select: {
      id: true,
      kind: true,
      label: true,
      source: true,
      sourceId: true,
      toolCallId: true,
      strategyTaskId: true,
      algorithmVersion: true,
      attributionStatus: true,
      createdAt: true,
    },
  });
  const evidence: StrategyEvidenceDto[] = evidenceRows.map((e) => ({
    id: e.id,
    kind: e.kind,
    label: e.label,
    source: e.source,
    sourceId: e.sourceId,
    toolCallId: e.toolCallId,
    strategyTaskId: e.strategyTaskId,
    algorithmVersion: e.algorithmVersion,
    attributionStatus: e.attributionStatus,
    createdAt: e.createdAt.toISOString(),
  }));

  return {
    plan: {
      id: plan.id,
      taskId: plan.taskId,
      investigationId: plan.investigationId,
      cityAdcode: plan.cityAdcode,
      goal: plan.goal,
      scope: (plan.scope as Record<string, unknown>) ?? {},
      constraints: (plan.constraints as Record<string, unknown>) ?? {},
      focus: (plan.focus as string[]) ?? [],
      stopConditions: (plan.stopConditions as string[]) ?? [],
      expectedOutputs: (plan.expectedOutputs as string[]) ?? [],
      status: plan.status,
      round: plan.round,
      maxRounds: plan.maxRounds,
      maxToolCalls: plan.maxToolCalls,
      timeBudgetMs: plan.timeBudgetMs,
      source: plan.source,
      driver: plan.driver,
      modelConfigId: plan.modelConfigId,
      modelCalls: {
        strategy: plan.strategyCalls,
        hypothesis: plan.hypothesisCalls,
        adjustment: plan.adjustmentCalls,
        challenge: plan.challengeCalls,
        total: plan.modelCalls.length,
      },
      modelBudgets: {
        strategy: plan.maxStrategyCalls,
        hypothesis: plan.maxHypothesisCalls,
        adjustment: plan.maxAdjustmentCalls,
        challenge: plan.maxChallengeCalls,
      },
      modelTokens: { input: plan.modelInputTokens, output: plan.modelOutputTokens },
      modelTimeoutMs: plan.modelTimeoutMs,
      summary: plan.summary,
      blockedReason: plan.blockedReason,
      ruleVersions: readRuleVersions(plan.constraints),
      startedAt: plan.startedAt?.toISOString() ?? null,
      finishedAt: plan.finishedAt?.toISOString() ?? null,
      createdAt: plan.createdAt.toISOString(),
    },
    progress: progressOf(tasks),
    tasks,
    hypotheses,
    adjustments,
    modelCalls,
    evidence,
    decision,
    trace: buildTrace({
      taskId,
      requirement: task ? { rawInput: task.rawInput, createdAt: task.createdAt } : null,
      plan,
      tasks,
      hypotheses,
      adjustments,
      toolCalls,
      evidence,
      decision,
    }),
  };
}

export async function getStrategyProgress(taskId: string, cityAdcode?: string): Promise<{ status: string; progress: StrategyProgressDto; planStatus: string; blockedReason: string | null }> {
  const plan = await loadPlan(taskId, cityAdcode);
  const tasks = plan.tasks.map(toTaskDto);
  return {
    status: plan.status,
    progress: progressOf(tasks),
    planStatus: plan.status,
    blockedReason: plan.blockedReason,
  };
}

export async function getStrategyHypotheses(taskId: string, cityAdcode?: string): Promise<HypothesisDto[]> {
  const plan = await loadPlan(taskId, cityAdcode);
  return plan.hypotheses.map(toHypothesisDto);
}

export async function getStrategyAdjustments(taskId: string, cityAdcode?: string): Promise<AdjustmentDto[]> {
  const plan = await loadPlan(taskId, cityAdcode);
  return plan.adjustments.map(toAdjustmentDto);
}

export async function getStrategyModelCalls(taskId: string, cityAdcode?: string): Promise<StrategyModelCallDto[]> {
  const plan = await loadPlan(taskId, cityAdcode);
  return plan.modelCalls.map(toModelCallDto);
}

export async function getStrategyRisk(taskId: string, cityAdcode?: string): Promise<RiskAssessment | null> {
  await loadPlan(taskId, cityAdcode);
  const d = await prisma.agentDecision.findUnique({ where: { taskId }, select: { riskAssessment: true } });
  return (d?.riskAssessment as unknown as RiskAssessment | null) ?? null;
}

export async function getStrategyDecision(taskId: string, cityAdcode?: string): Promise<StrategyDecisionDto | null> {
  await loadPlan(taskId, cityAdcode);
  return decisionDto(taskId);
}

export async function getStrategyTrace(taskId: string, cityAdcode?: string): Promise<StrategyTraceEventDto[]> {
  const detail = await getStrategyDetail(taskId, cityAdcode);
  return detail.trace;
}
