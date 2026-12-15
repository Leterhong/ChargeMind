import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { runTool, type ToolContext, type ToolName } from "@/lib/ai-agent/tools";
import type { AgentRequirement, ToolExecutionResult } from "@/lib/ai-agent/types";
import { hashJson, normalizeToolArgs } from "@/lib/agent/counterfactual/counterfactual-metrics";
import {
  buildExecutionPlan,
  hashExecutionPlanSnapshot,
  normalizeExecutionLimits,
  type ExecutionPlanSnapshot,
  type ExecutionPlanStep,
} from "./strategy-execution-plan";

export type StrategyToolRunner = (tool: string, args: unknown) => Promise<ToolExecutionResult>;

export interface CreateExecutionInput {
  taskId: string;
  cityAdcode: string;
  scenarioId: string;
  approvalId: string;
  createdBy: string;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function jsonValue(value: unknown): Prisma.InputJsonValue {
  if (value === undefined) return {};
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function numericMetric(metrics: unknown, key: string): number | null {
  const obj = asObject(metrics);
  const metric = obj ? asObject(obj[key]) : null;
  const value = metric?.value;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stepArgs(value: unknown): unknown {
  return value ?? {};
}

export function toStrategyExecutionDto(row: {
  id: string; taskId: string; cityAdcode: string; scenarioId: string; approvalId: string; analysisId: string;
  attempt: number; status: string; planHash: string; planSnapshot: unknown; approvalSnapshot: unknown;
  baselineMetrics: unknown; taskStatusBefore: string | null; taskStatusAfter: string | null;
  startedAt: Date | null; finishedAt: Date | null; errorMessage: string | null;
  createdBy: string; createdAt: Date; updatedAt: Date;
}) {
  return {
    id: row.id,
    taskId: row.taskId,
    cityAdcode: row.cityAdcode,
    scenarioId: row.scenarioId,
    approvalId: row.approvalId,
    analysisId: row.analysisId,
    attempt: row.attempt,
    status: row.status,
    planHash: row.planHash,
    planSnapshot: row.planSnapshot,
    approvalSnapshot: row.approvalSnapshot,
    baselineMetrics: row.baselineMetrics,
    taskStatusBefore: row.taskStatusBefore,
    taskStatusAfter: row.taskStatusAfter,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    errorMessage: row.errorMessage,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function createStrategyExecution(input: CreateExecutionInput) {
  const approval = await prisma.strategyApproval.findUnique({
    where: { id: input.approvalId },
    include: {
      task: { select: { id: true, cityAdcode: true, status: true } },
      scenario: { select: { scenarioType: true } },
    },
  });
  if (!approval) throw Errors.notFound("策略审批");
  if (approval.taskId !== input.taskId || approval.cityAdcode !== input.cityAdcode || approval.scenarioId !== input.scenarioId) {
    throw Errors.forbidden("审批不属于当前任务、城市或场景");
  }
  if (approval.status !== "approved") throw Errors.invalid("只有 approved 的替代方案可以创建执行");
  if (approval.expiresAt && approval.expiresAt.getTime() <= Date.now()) throw Errors.invalid("审批已过期，拒绝创建执行");
  const analysis = await prisma.counterfactualAnalysis.findUnique({ where: { id: approval.analysisId } });
  if (!analysis || analysis.scenarioId !== approval.scenarioId) throw Errors.invalid("审批绑定的分析不存在或不属于该场景");
  if (analysis.status !== "completed" || analysis.validationStatus !== "ok") throw Errors.invalid("审批绑定的分析不是有效成功版本");
  if (analysis.version !== approval.analysisVersion || analysis.inputFingerprint !== approval.analysisInputFingerprint) {
    throw Errors.invalid("审批绑定的分析版本或 fingerprint 已不一致，拒绝执行");
  }
  if (hashJson(analysis.alternativePlan) !== approval.alternativePlanHash) {
    throw Errors.invalid("审批绑定的替代方案 hash 不一致，拒绝执行");
  }
  if (approval.baselineFingerprint !== (await prisma.counterfactualScenario.findUniqueOrThrow({ where: { id: approval.scenarioId } })).baselineFingerprint) {
    throw Errors.invalid("审批绑定的基线 fingerprint 已不一致，拒绝执行");
  }

  const executionLimits = normalizeExecutionLimits(approval.executionLimits, { maxToolCalls: 28, maxMinutes: 6 });
  const plan: ExecutionPlanSnapshot = await buildExecutionPlan({
    scenarioId: approval.scenarioId,
    approvalId: approval.id,
    analysisId: approval.analysisId,
    analysisVersion: approval.analysisVersion,
    analysisInputFingerprint: approval.analysisInputFingerprint,
    baselineFingerprint: approval.baselineFingerprint,
    alternativePlan: approval.alternativePlan,
    executionLimits,
  });

  const existing = await prisma.strategyExecution.findFirst({
    where: { approvalId: approval.id },
    orderBy: { attempt: "desc" },
  });
  if (existing && ["pending", "queued", "running", "blocked", "partially_completed", "completed"].includes(existing.status)) {
    return { execution: toStrategyExecutionDto(existing), created: false, plan };
  }
  const latestAttempt = existing?.attempt ?? 0;
  let row;
  try {
    row = await prisma.strategyExecution.create({
      data: {
        taskId: approval.taskId,
        cityAdcode: approval.cityAdcode,
        scenarioId: approval.scenarioId,
        approvalId: approval.id,
        analysisId: approval.analysisId,
        attempt: latestAttempt + 1,
        status: plan.executable ? "pending" : "blocked",
        planHash: plan.planHash,
        planSnapshot: plan as unknown as Prisma.InputJsonValue,
        approvalSnapshot: {
          id: approval.id,
          status: approval.status,
          analysisId: approval.analysisId,
          analysisVersion: approval.analysisVersion,
          analysisInputFingerprint: approval.analysisInputFingerprint,
          baselineFingerprint: approval.baselineFingerprint,
          alternativePlanHash: approval.alternativePlanHash,
          scenarioType: approval.scenario.scenarioType,
          executionLimits: approval.executionLimits,
          requestedBy: approval.requestedBy,
          decidedBy: approval.decidedBy,
          decidedAt: approval.decidedAt,
          decisionNote: approval.decisionNote,
        } as unknown as Prisma.InputJsonValue,
        baselineMetrics: jsonValue(analysis.baselineMetrics),
        taskStatusBefore: approval.task.status,
        taskStatusAfter: null,
        createdBy: input.createdBy,
        errorMessage: plan.executable ? null : plan.blockedReasons.join("; ").slice(0, 2000),
      },
    });
  } catch (e) {
    // 并发创建时唯一键 [approvalId, attempt] 只允许一个请求成功；另一个返回已创建的执行，不重复消耗工具预算。
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const concurrent = await prisma.strategyExecution.findFirst({ where: { approvalId: approval.id }, orderBy: { attempt: "desc" } });
      if (concurrent) return { execution: toStrategyExecutionDto(concurrent), created: false, plan };
    }
    throw e;
  }
  return { execution: toStrategyExecutionDto(row), created: true, plan };
}

function planSteps(plan: unknown): ExecutionPlanStep[] {
  const obj = asObject(plan);
  return Array.isArray(obj?.steps) ? (obj.steps as unknown as ExecutionPlanStep[]) : [];
}

function argsKey(tool: string, args: unknown): string {
  return `${tool}|${normalizeToolArgs(args)}`;
}

async function recordOutcomeAndLearning(executionId: string) {
  const execution = await prisma.strategyExecution.findUnique({
    where: { id: executionId },
    include: { calls: { orderBy: { stepIndex: "asc" } }, approval: true },
  });
  if (!execution) throw Errors.notFound("策略执行");
  const analysis = await prisma.counterfactualAnalysis.findUnique({ where: { id: execution.analysisId } });
  if (!analysis) throw Errors.notFound("反事实分析");
  const plan = asObject(execution.planSnapshot) ?? {};
  const actualCalls = execution.calls.filter((c) => !["skipped", "cancelled"].includes(c.status));
  const successful = actualCalls.filter((c) => c.status === "ok");
  const failed = actualCalls.filter((c) => c.status === "error");
  const skipped = execution.calls.filter((c) => c.status === "skipped");
  const cancelled = execution.calls.filter((c) => c.status === "cancelled");
  const baselineCalls = numericMetric(analysis.baselineMetrics, "toolCallCount");
  const plannedCalls = Number(plan.expectedToolCallCount ?? 0);
  const groups = new Map<string, number>();
  for (const call of successful) groups.set(argsKey(call.tool, call.args), (groups.get(argsKey(call.tool, call.args)) ?? 0) + 1);
  const duplicateCalls = [...groups.values()].reduce((sum, n) => sum + Math.max(0, n - 1), 0);
  const durationMs = execution.calls.reduce((sum, c) => sum + (c.durationMs ?? 0), 0);

  const actualMetrics = {
    status: actualCalls.length > 0 ? "observed" : "unknown",
    toolCalls: { status: actualCalls.length > 0 ? "observed" : "unknown", value: actualCalls.length, unit: "calls", basis: "StrategyExecutionCall" },
    successfulToolCalls: { status: actualCalls.length > 0 ? "observed" : "unknown", value: successful.length, unit: "calls", basis: "StrategyExecutionCall.status=ok" },
    failedToolCalls: { status: actualCalls.length > 0 ? "observed" : "unknown", value: failed.length, unit: "calls", basis: "StrategyExecutionCall.status=error" },
    skippedToolCalls: { status: "observed", value: skipped.length, unit: "calls", basis: "StrategyExecutionCall.status=skipped" },
    cancelledToolCalls: { status: "observed", value: cancelled.length, unit: "calls", basis: "StrategyExecutionCall.status=cancelled" },
    duplicateCalls: { status: actualCalls.length > 0 ? "observed" : "unknown", value: duplicateCalls, unit: "calls", basis: "tool+normalized args 分组" },
    durationMs: { status: actualCalls.length > 0 ? "observed" : "unknown", value: durationMs, unit: "ms", basis: "StrategyExecutionCall.durationMs 求和" },
    evidenceProduced: { status: "unknown", value: null, unit: "evidence", basis: "执行只记录工具结果；不把结果自动写成 AgentEvidence" },
    hypothesisValidationChanges: { status: "unknown", value: null, unit: "hypotheses", basis: "没有执行后重新验证假设的真实记录" },
    decisionSupportChanges: { status: "unknown", value: null, unit: "decisions", basis: "没有执行后决策修订的真实记录" },
    newRisks: { status: "unknown", value: null, unit: "risks", basis: "执行结果未自动解释为新风险" },
  };
  const differences = {
    baselineToolCalls: baselineCalls,
    plannedToolCalls: plannedCalls,
    actualToolCalls: actualCalls.length,
    toolCallDeltaVsBaseline: baselineCalls === null ? null : actualCalls.length - baselineCalls,
    toolCallDeltaVsPlanned: actualCalls.length - plannedCalls,
    successfulToolCalls: successful.length,
    failedToolCalls: failed.length,
    skippedToolCalls: skipped.length,
    duplicateCalls,
    successRate: actualCalls.length > 0 ? successful.length / actualCalls.length : null,
    evidenceGain: "unknown",
    hypothesisValidationGain: "unknown",
    decisionChanged: "unknown",
    newRisks: "unknown",
    note: "actual 来自 StrategyExecutionCall；planned 来自批准计划；baseline 来自 Phase 1.0 真实调查；没有真实执行数据时保持 unknown。",
  };

  await prisma.strategyOutcome.upsert({
    where: { executionId },
    create: {
      executionId,
      status: actualCalls.length > 0 ? "observed" : "unknown",
      baselineMetrics: jsonValue(analysis.baselineMetrics),
      plannedMetrics: { expectedToolCallCount: plannedCalls, plannedTaskCount: Number(plan.plannedTaskCount ?? 0) } as unknown as Prisma.InputJsonValue,
      actualMetrics: actualMetrics as unknown as Prisma.InputJsonValue,
      differences: differences as unknown as Prisma.InputJsonValue,
      resultSummary: `实际工具调用 ${actualCalls.length} 次：成功 ${successful.length}，失败 ${failed.length}，跳过 ${skipped.length}；基线 ${baselineCalls ?? "unknown"} 次。`,
    },
    update: {
      status: actualCalls.length > 0 ? "observed" : "unknown",
      baselineMetrics: jsonValue(analysis.baselineMetrics),
      plannedMetrics: { expectedToolCallCount: plannedCalls, plannedTaskCount: Number(plan.plannedTaskCount ?? 0) } as unknown as Prisma.InputJsonValue,
      actualMetrics: actualMetrics as unknown as Prisma.InputJsonValue,
      differences: differences as unknown as Prisma.InputJsonValue,
      resultSummary: `实际工具调用 ${actualCalls.length} 次：成功 ${successful.length}，失败 ${failed.length}，跳过 ${skipped.length}；基线 ${baselineCalls ?? "unknown"} 次。`,
    },
  });

  let result: string;
  if (execution.status === "cancelled") result = "inconclusive";
  else if (execution.status === "blocked" || execution.status === "failed") result = "insufficient_data";
  else if (actualCalls.length === 0) result = "insufficient_data";
  else if (failed.length > 0) result = successful.length > 0 ? "partially_improved" : "insufficient_data";
  else if (baselineCalls === null) result = "insufficient_data";
  else if (actualCalls.length < baselineCalls) result = "partially_improved";
  else if (actualCalls.length === baselineCalls) result = "no_measurable_improvement";
  else result = "regressed";

  const reasons: string[] = [];
  reasons.push(`实际工具调用 ${actualCalls.length}，基线 ${baselineCalls ?? "unknown"}，批准计划 ${plannedCalls}`);
  if (failed.length > 0) reasons.push(`失败工具调用 ${failed.length}，部分成功不能当作全部成功`);
  if (duplicateCalls > 0) reasons.push(`成功调用中仍有 ${duplicateCalls} 次完全重复`);
  if (result === "partially_improved") reasons.push("只证明调用数量/执行完成度改善，不能证明决策质量或收入改善");
  if (result === "insufficient_data") reasons.push("缺少真实执行数据或执行未成功，不能判定策略有效");
  const dimensions = [
    { key: "execution_completion", status: execution.status, observed: actualCalls.length, planned: plannedCalls },
    { key: "duplicate_investigation", status: "observed", observed: duplicateCalls, planned: 0 },
    { key: "evidence_gain", status: "unknown", observed: null, planned: null, reason: "不把工具结果自动冒充 AgentEvidence" },
    { key: "hypothesis_coverage", status: "unknown", observed: null, planned: null, reason: "执行不改写历史假设，也没有执行后假设验证记录" },
    { key: "decision_support", status: "unknown", observed: null, planned: null, reason: "没有真实决策变化证据" },
    { key: "new_risks", status: "unknown", observed: null, planned: null, reason: "没有真实风险复核记录" },
  ];

  await prisma.strategyEffectiveness.upsert({
    where: { executionId },
    create: {
      executionId,
      result,
      dimensions: dimensions as unknown as Prisma.InputJsonValue,
      reasons: reasons as unknown as Prisma.InputJsonValue,
      supportingEvidence: successful.map((c) => ({ callId: c.id, tool: c.tool, summary: c.resultSummary, sources: c.sources })) as unknown as Prisma.InputJsonValue,
    },
    update: {
      result,
      dimensions: dimensions as unknown as Prisma.InputJsonValue,
      reasons: reasons as unknown as Prisma.InputJsonValue,
      supportingEvidence: successful.map((c) => ({ callId: c.id, tool: c.tool, summary: c.resultSummary, sources: c.sources })) as unknown as Prisma.InputJsonValue,
    },
  });

  const task = await prisma.agentTask.findUnique({ where: { id: execution.taskId }, select: { intent: true, datasetVersion: true } });
  const learningStatus = result === "validated_improved" ? "validated" : "candidate";
  // 只从真实完成（含部分完成）的执行中沉淀经验；取消、blocked、全失败不生成经验。
  const shouldLearn = ["completed", "partially_completed"].includes(execution.status) && actualCalls.length > 0;
  if (!shouldLearn) return;
  await prisma.strategyLearningRecord.upsert({
    where: { executionId },
    create: {
      taskId: execution.taskId,
      cityAdcode: execution.cityAdcode,
      scenarioId: execution.scenarioId,
      approvalId: execution.approvalId,
      executionId,
      status: learningStatus,
      title: `策略执行经验 ${execution.analysisId.slice(0, 8)}`,
      originalStrategy: { baselineMetrics: analysis.baselineMetrics } as unknown as Prisma.InputJsonValue,
      alternativeStrategy: { plan: execution.planSnapshot, approval: execution.approvalSnapshot } as unknown as Prisma.InputJsonValue,
      observedResult: { outcome: actualMetrics, differences } as unknown as Prisma.InputJsonValue,
      effectivenessResult: result,
      supportingEvidence: successful.map((c) => ({ callId: c.id, tool: c.tool, summary: c.resultSummary })) as unknown as Prisma.InputJsonValue,
      failureReason: failed.length > 0 ? `失败工具调用 ${failed.length} 次` : null,
      applicableConditions: { cityAdcode: execution.cityAdcode, scenarioType: String(asObject(execution.approvalSnapshot)?.scenarioType ?? "unknown"), requiresApproval: true } as unknown as Prisma.InputJsonValue,
      inapplicableConditions: { otherCities: true, unknownData: true, noRealExecution: true } as unknown as Prisma.InputJsonValue,
      businessScenario: task?.intent ?? "site_selection",
      dataVersion: task?.datasetVersion ?? null,
      confidence: actualCalls.length > 0 ? "observed_execution" : "unknown",
      validationStatus: learningStatus === "validated" ? "validated" : "candidate",
    },
    update: {
      status: learningStatus,
      observedResult: { outcome: actualMetrics, differences } as unknown as Prisma.InputJsonValue,
      effectivenessResult: result,
      supportingEvidence: successful.map((c) => ({ callId: c.id, tool: c.tool, summary: c.resultSummary })) as unknown as Prisma.InputJsonValue,
      failureReason: failed.length > 0 ? `失败工具调用 ${failed.length} 次` : null,
      confidence: actualCalls.length > 0 ? "observed_execution" : "unknown",
      validationStatus: learningStatus === "validated" ? "validated" : "candidate",
    },
  });
}

function buildToolContext(task: { id: string; cityAdcode: string; requirement: unknown; intent: string }, cityName: string): ToolContext {
  return {
    taskId: task.id,
    cityAdcode: task.cityAdcode,
    cityName,
    requirement: task.requirement as AgentRequirement,
    artifacts: {},
  };
}

export async function runStrategyExecution(input: {
  taskId: string;
  cityAdcode: string;
  scenarioId: string;
  executionId: string;
  toolRunner?: StrategyToolRunner;
}) {
  const execution = await prisma.strategyExecution.findUnique({
    where: { id: input.executionId },
    include: { approval: true, calls: { orderBy: { stepIndex: "asc" } } },
  });
  if (!execution) throw Errors.notFound("策略执行");
  if (execution.taskId !== input.taskId || execution.cityAdcode !== input.cityAdcode || execution.scenarioId !== input.scenarioId) {
    throw Errors.forbidden("执行不属于当前任务、城市或场景");
  }
  if (execution.status === "running") return { execution: toStrategyExecutionDto(execution), calls: execution.calls, executed: false };
  if (["completed", "blocked", "cancelled", "partially_completed"].includes(execution.status)) {
    return { execution: toStrategyExecutionDto(execution), calls: execution.calls, executed: false };
  }
  if (!["pending", "queued"].includes(execution.status)) throw Errors.invalid(`执行状态 ${execution.status} 不可运行`);
  if (execution.approval.status !== "approved") throw Errors.invalid("审批不是 approved 状态，拒绝执行");
  const plan = asObject(execution.planSnapshot);
  if (!plan || plan.executable !== true) throw Errors.invalid("执行计划快照不可执行");
  if (hashExecutionPlanSnapshot(execution.planSnapshot as unknown as ExecutionPlanSnapshot) !== execution.planHash) throw Errors.invalid("执行计划快照 hash 不一致，拒绝执行");

  const started = await prisma.strategyExecution.updateMany({
    where: { id: execution.id, status: { in: ["pending", "queued"] } },
    data: { status: "running", startedAt: new Date() },
  });
  if (started.count === 0) {
    const current = await prisma.strategyExecution.findUniqueOrThrow({ where: { id: execution.id }, include: { calls: true } });
    return { execution: toStrategyExecutionDto(current), calls: current.calls, executed: false };
  }

  const task = await prisma.agentTask.findUniqueOrThrow({ where: { id: execution.taskId }, select: { id: true, cityAdcode: true, requirement: true, intent: true } });
  const region = await prisma.administrativeRegion.findUnique({ where: { adcode: execution.cityAdcode }, select: { name: true, shortName: true } }).catch(() => null);
  const ctx = buildToolContext(task, region?.shortName ?? region?.name ?? execution.cityAdcode);
  const steps = planSteps(execution.planSnapshot);
  const maxDurationMs = Number(asObject(plan.budget)?.maxDurationMs ?? 60000);
  const runStarted = Date.now();
  let cancellationObserved = false;

  for (const step of steps) {
    const current = await prisma.strategyExecution.findUnique({ where: { id: execution.id }, select: { status: true } });
    if (current?.status === "cancelled") {
      cancellationObserved = true;
      await prisma.strategyExecutionCall.create({
        data: { executionId: execution.id, stepIndex: step.stepIndex, strategyTaskId: step.proposedTaskId, tool: step.tool, args: jsonValue(step.args), status: "cancelled", errorMessage: "用户取消后不再执行", startedAt: new Date(), finishedAt: new Date() },
      });
      continue;
    }
    if (step.status === "blocked") {
      await prisma.strategyExecutionCall.create({
        data: { executionId: execution.id, stepIndex: step.stepIndex, strategyTaskId: step.proposedTaskId, tool: step.tool, args: jsonValue(step.args), status: "skipped", errorMessage: step.reason ?? "计划步骤被阻止", startedAt: new Date(), finishedAt: new Date() },
      });
      continue;
    }
    if (Date.now() - runStarted > maxDurationMs) {
      await prisma.strategyExecutionCall.create({
        data: { executionId: execution.id, stepIndex: step.stepIndex, strategyTaskId: step.proposedTaskId, tool: step.tool, args: jsonValue(step.args), status: "skipped", errorMessage: "超过执行时间预算", startedAt: new Date(), finishedAt: new Date() },
      });
      continue;
    }

    const t0 = Date.now();
    const startedAt = new Date();
    try {
      const runner = input.toolRunner ?? ((tool, args) => runTool(tool as ToolName, args, ctx));
      const result = await runner(step.tool, stepArgs(step.args));
      const afterTool = await prisma.strategyExecution.findUnique({ where: { id: execution.id }, select: { status: true } });
      if (afterTool?.status === "cancelled") {
        cancellationObserved = true;
        await prisma.strategyExecutionCall.create({
          data: {
            executionId: execution.id,
            stepIndex: step.stepIndex,
            strategyTaskId: step.proposedTaskId,
            tool: step.tool,
            args: jsonValue(step.args),
            status: "cancelled",
            resultSummary: result.summary.slice(0, 2000),
            resultData: jsonValue(result.data),
            evidence: jsonValue(result.evidence),
            sources: jsonValue(result.citations),
            isSimulated: Boolean(input.toolRunner),
            errorMessage: "用户在工具返回前取消；该结果未计入成功调用",
            durationMs: Date.now() - t0,
            startedAt,
            finishedAt: new Date(),
          },
        });
        continue;
      }
      await prisma.strategyExecutionCall.create({
        data: {
          executionId: execution.id,
          stepIndex: step.stepIndex,
          strategyTaskId: step.proposedTaskId,
          tool: step.tool,
          args: jsonValue(step.args),
          status: "ok",
          resultSummary: result.summary.slice(0, 2000),
          resultData: jsonValue(result.data),
          evidence: jsonValue(result.evidence),
          sources: jsonValue(result.citations),
          isSimulated: Boolean(input.toolRunner),
          durationMs: Date.now() - t0,
          startedAt,
          finishedAt: new Date(),
        },
      });
    } catch (e) {
      await prisma.strategyExecutionCall.create({
        data: {
          executionId: execution.id,
          stepIndex: step.stepIndex,
          strategyTaskId: step.proposedTaskId,
          tool: step.tool,
          args: jsonValue(step.args),
          status: "error",
          errorMessage: errorText(e).slice(0, 2000),
          isSimulated: Boolean(input.toolRunner),
          durationMs: Date.now() - t0,
          startedAt,
          finishedAt: new Date(),
        },
      });
    }
    const after = await prisma.strategyExecution.findUnique({ where: { id: execution.id }, select: { status: true } });
    if (after?.status === "cancelled") cancellationObserved = true;
  }

  const calls = await prisma.strategyExecutionCall.findMany({ where: { executionId: execution.id }, orderBy: { stepIndex: "asc" } });
  const actual = calls.filter((c) => !["skipped", "cancelled"].includes(c.status));
  const ok = actual.filter((c) => c.status === "ok").length;
  const errors = actual.filter((c) => c.status === "error").length;
  let status: string;
  if (cancellationObserved || (await prisma.strategyExecution.findUnique({ where: { id: execution.id }, select: { status: true } }))?.status === "cancelled") {
    status = "cancelled";
  } else if (actual.length === 0) {
    status = "blocked";
  } else if (errors > 0 && ok > 0) {
    status = "partially_completed";
  } else if (errors > 0) {
    status = "failed";
  } else {
    status = "completed";
  }

  await prisma.strategyExecution.updateMany({
    where: { id: execution.id, status: "running" },
    data: {
      status,
      finishedAt: new Date(),
      taskStatusAfter: (await prisma.agentTask.findUnique({ where: { id: execution.taskId }, select: { status: true } }))?.status ?? null,
      errorMessage: status === "completed" ? null : calls.filter((c) => c.errorMessage).map((c) => c.errorMessage).slice(0, 3).join("; ").slice(0, 2000),
    },
  });
  await recordOutcomeAndLearning(execution.id);
  const final = await prisma.strategyExecution.findUniqueOrThrow({ where: { id: execution.id }, include: { calls: { orderBy: { stepIndex: "asc" } } } });
  return { execution: toStrategyExecutionDto(final), calls: final.calls, executed: true };
}

export async function cancelStrategyExecution(input: {
  taskId: string;
  cityAdcode: string;
  scenarioId: string;
  executionId: string;
}) {
  const execution = await prisma.strategyExecution.findUnique({ where: { id: input.executionId } });
  if (!execution) throw Errors.notFound("策略执行");
  if (execution.taskId !== input.taskId || execution.cityAdcode !== input.cityAdcode || execution.scenarioId !== input.scenarioId) {
    throw Errors.forbidden("执行不属于当前任务、城市或场景");
  }
  if (execution.status === "cancelled") return toStrategyExecutionDto(execution);
  if (!["pending", "queued", "running"].includes(execution.status)) throw Errors.invalid(`执行状态 ${execution.status} 不可取消`);
  const updated = await prisma.strategyExecution.updateMany({
    where: { id: execution.id, status: { in: ["pending", "queued", "running"] } },
    data: { status: "cancelled", finishedAt: new Date(), errorMessage: "用户主动取消" },
  });
  if (updated.count === 0) {
    return toStrategyExecutionDto(await prisma.strategyExecution.findUniqueOrThrow({ where: { id: execution.id } }));
  }
  return toStrategyExecutionDto(await prisma.strategyExecution.findUniqueOrThrow({ where: { id: execution.id } }));
}

export async function getStrategyExecution(input: { taskId: string; cityAdcode: string; scenarioId: string; executionId: string }) {
  const row = await prisma.strategyExecution.findUnique({
    where: { id: input.executionId },
    include: { calls: { orderBy: { stepIndex: "asc" } }, outcome: true, effectiveness: true, learningRecords: true },
  });
  if (!row) throw Errors.notFound("策略执行");
  if (row.taskId !== input.taskId || row.cityAdcode !== input.cityAdcode || row.scenarioId !== input.scenarioId) {
    throw Errors.forbidden("执行不属于当前任务、城市或场景");
  }
  return { execution: toStrategyExecutionDto(row), calls: row.calls, outcome: row.outcome, effectiveness: row.effectiveness, learningRecords: row.learningRecords };
}

export async function listStrategyExecutions(input: { taskId: string; cityAdcode: string; scenarioId: string }) {
  const rows = await prisma.strategyExecution.findMany({
    where: { taskId: input.taskId, cityAdcode: input.cityAdcode, scenarioId: input.scenarioId },
    orderBy: { createdAt: "desc" },
    include: { calls: { select: { status: true } }, outcome: true, effectiveness: true },
  });
  return rows.map((r) => ({
    ...toStrategyExecutionDto(r),
    callSummary: { total: r.calls.length, ok: r.calls.filter((c) => c.status === "ok").length, error: r.calls.filter((c) => c.status === "error").length },
    outcome: r.outcome,
    effectiveness: r.effectiveness,
  }));
}
