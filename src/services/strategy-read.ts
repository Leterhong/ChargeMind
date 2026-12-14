import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import type { RiskAssessment } from "@/services/strategy-engine";

/**
 * V2.9 策略决策引擎读取层：只读查询，所有入口都校验任务归属城市。
 * 前端不能通过这些接口修改调查结果（写操作只发生在服务端引擎）。
 */

export interface StrategyTaskDto {
  id: string;
  strategyId: string;
  title: string;
  objective: string;
  hypothesisCode: string | null;
  requiredTools: string[];
  dependencies: string[];
  priority: number;
  status: string;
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
}

export interface AdjustmentDto {
  id: string;
  round: number;
  trigger: string;
  reason: string;
  beforePlan: unknown;
  afterPlan: unknown;
  triggerEvidenceIds: string[];
  modelCall: boolean;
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
  summary: string | null;
  blockedReason: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface StrategyDecisionDto {
  decisionType: string;
  recommendedCandidateId: string | null;
  rationale: string;
  conditions: string[];
  nextActions: string[];
  confidence: string | null;
  evidenceIds: string[];
  counterQuestions: string[];
  riskAssessment: RiskAssessment | null;
  modelNarrative: string | null;
}

export interface StrategyTraceEventDto {
  at: string;
  kind: "plan" | "task" | "tool" | "hypothesis" | "adjustment" | "decision";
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
    },
  });
  if (!plan) throw Errors.notFound("策略计划");
  return plan;
}

function toTaskDto(t: {
  id: string;
  strategyId: string;
  title: string;
  objective: string;
  hypothesisCode: string | null;
  requiredTools: unknown;
  dependencies: unknown;
  priority: number;
  status: string;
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
    title: t.title,
    objective: t.objective,
    hypothesisCode: t.hypothesisCode,
    requiredTools: (t.requiredTools as string[]) ?? [],
    dependencies: (t.dependencies as string[]) ?? [],
    priority: t.priority,
    status: t.status,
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
}): HypothesisDto {
  return {
    id: h.id,
    code: h.code,
    statement: h.statement,
    source: h.source,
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
    decisionType: d.decisionType,
    recommendedCandidateId: d.recommendedCandidateId,
    rationale: d.rationale,
    conditions: (d.conditions as string[] | null) ?? [],
    nextActions: (d.nextActions as string[] | null) ?? [],
    confidence: d.confidence,
    evidenceIds: (d.evidenceIds as string[]) ?? [],
    counterQuestions: (d.counterQuestions as string[] | null) ?? [],
    riskAssessment: risk,
    modelNarrative: d.modelNarrative,
  };
}

function buildTrace(args: {
  plan: { createdAt: Date; goal: string; status: string; blockedReason: string | null };
  tasks: StrategyTaskDto[];
  hypotheses: HypothesisDto[];
  adjustments: AdjustmentDto[];
  toolCalls: Array<{ id: string; tool: string; status: string; resultSummary: string; errorMessage: string | null; createdAt: Date; source: string }>;
  decision: StrategyDecisionDto | null;
}): StrategyTraceEventDto[] {
  const events: StrategyTraceEventDto[] = [];
  events.push({
    at: args.plan.createdAt.toISOString(),
    kind: "plan",
    title: "策略制定",
    detail: `调查目标：${args.plan.goal}`,
    status: args.plan.status,
    evidenceIds: [],
  });
  for (const t of args.tasks) {
    const at = t.startedAt ?? t.finishedAt ?? args.plan.createdAt.toISOString();
    events.push({
      at,
      kind: "task",
      title: `${t.strategyId} ${t.title}`,
      detail: t.summary ?? t.objective,
      status: t.status,
      evidenceIds: t.evidenceIds,
    });
  }
  for (const c of args.toolCalls) {
    events.push({
      at: c.createdAt.toISOString(),
      kind: "tool",
      title: `工具 ${c.tool}`,
      detail: c.resultSummary || c.errorMessage || "无结果摘要",
      status: c.status,
      evidenceIds: [],
    });
  }
  for (const h of args.hypotheses) {
    if (!h.verifiedAt) continue;
    events.push({
      at: h.verifiedAt,
      kind: "hypothesis",
      title: `假设 ${h.code}：${h.status}`,
      detail: h.conclusion ?? h.statement,
      status: h.status,
      evidenceIds: [...h.supportingEvidenceIds, ...h.opposingEvidenceIds],
    });
  }
  for (const a of args.adjustments) {
    events.push({
      at: a.createdAt,
      kind: "adjustment",
      title: `策略调整（${a.trigger}）`,
      detail: a.reason,
      status: "adjusted",
      evidenceIds: a.triggerEvidenceIds,
    });
  }
  if (args.decision) {
    events.push({
      at: new Date().toISOString(),
      kind: "decision",
      title: `最终决策：${args.decision.decisionType}`,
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
  const adjustments: AdjustmentDto[] = plan.adjustments.map((a) => ({
    id: a.id,
    round: a.round,
    trigger: a.trigger,
    reason: a.reason,
    beforePlan: a.beforePlan,
    afterPlan: a.afterPlan,
    triggerEvidenceIds: (a.triggerEvidenceIds as string[] | null) ?? [],
    modelCall: a.modelCall,
    createdAt: a.createdAt.toISOString(),
  }));
  const decision = await decisionDto(taskId);
  const toolCalls = await prisma.agentToolCall.findMany({
    where: { taskId, tool: { not: "model_risk_review" } },
    orderBy: { createdAt: "asc" },
    select: { id: true, tool: true, status: true, resultSummary: true, errorMessage: true, createdAt: true, source: true },
  });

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
      summary: plan.summary,
      blockedReason: plan.blockedReason,
      startedAt: plan.startedAt?.toISOString() ?? null,
      finishedAt: plan.finishedAt?.toISOString() ?? null,
      createdAt: plan.createdAt.toISOString(),
    },
    progress: progressOf(tasks),
    tasks,
    hypotheses,
    adjustments,
    decision,
    trace: buildTrace({ plan, tasks, hypotheses, adjustments, toolCalls, decision }),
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
  return plan.adjustments.map((a) => ({
    id: a.id,
    round: a.round,
    trigger: a.trigger,
    reason: a.reason,
    beforePlan: a.beforePlan,
    afterPlan: a.afterPlan,
    triggerEvidenceIds: (a.triggerEvidenceIds as string[] | null) ?? [],
    modelCall: a.modelCall,
    createdAt: a.createdAt.toISOString(),
  }));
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
