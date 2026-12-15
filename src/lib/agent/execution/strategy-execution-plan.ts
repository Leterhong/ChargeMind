import { TOOL_DEFS, type ToolName } from "@/lib/ai-agent/tools";
import { buildCounterfactualContext } from "@/lib/agent/counterfactual/counterfactual-scenario";
import { hashJson } from "@/lib/agent/counterfactual/counterfactual-metrics";
import type { AlternativePlan, AlternativeTask } from "@/lib/agent/counterfactual/counterfactual-types";

export interface ExecutionPlanStep {
  stepIndex: number;
  proposedTaskId: string;
  baselineStrategyId: string | null;
  tool: string;
  args: unknown;
  status: "ready" | "blocked";
  reason: string | null;
  /** 工具来自真实注册表，参数必须通过真实 Zod Schema */
  toolValid: boolean;
  argsValid: boolean;
}

export interface ExecutionPlanSnapshot {
  schemaVersion: "v210-phase1.2-execution-plan";
  scenarioId: string;
  approvalId: string;
  analysisId: string;
  analysisVersion: number;
  analysisInputFingerprint: string;
  baselineFingerprint: string;
  planHash: string;
  executable: boolean;
  steps: ExecutionPlanStep[];
  removedTaskIds: string[];
  plannedTaskCount: number;
  expectedToolCallCount: number;
  budget: { maxToolCalls: number; maxDurationMs: number };
  blockedReasons: string[];
}

export interface ExecutionLimits {
  allowScopeExpansion: boolean;
  maxToolCalls: number;
  maxDurationMs: number;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function normalizeExecutionLimits(raw: unknown, taskBudget: unknown): ExecutionLimits {
  const value = asObject(raw) ?? {};
  const budget = asObject(taskBudget) ?? {};
  const maxToolCalls = Number(value.maxToolCalls ?? budget.maxToolCalls ?? 28);
  const maxMinutes = Number(value.maxMinutes ?? budget.maxMinutes ?? 6);
  return {
    allowScopeExpansion: value.allowScopeExpansion === true,
    maxToolCalls: Number.isFinite(maxToolCalls) ? Math.min(28, Math.max(1, Math.floor(maxToolCalls))) : 28,
    maxDurationMs: Number.isFinite(Number(value.maxDurationMs))
      ? Math.min(10 * 60_000, Math.max(30_000, Math.floor(Number(value.maxDurationMs))))
      : Math.min(10 * 60_000, Math.max(30_000, Math.round(maxMinutes * 60_000))),
  };
}

function parsePlan(raw: unknown): AlternativePlan | null {
  const plan = asObject(raw);
  if (!plan || !Array.isArray(plan.tasks) || plan.planningStatus !== "not_executed") return null;
  return raw as AlternativePlan;
}

function taskDependenciesValid(tasks: AlternativeTask[]): string[] {
  const active = tasks.filter((t) => t.action !== "remove");
  const ids = new Set(active.map((t) => t.proposedTaskId));
  const errors: string[] = [];
  for (const task of active) {
    for (const dep of task.dependencies ?? []) {
      if (!ids.has(dep)) errors.push(`任务 ${task.proposedTaskId} 依赖 ${dep}，但依赖不在批准计划中`);
    }
  }
  // DFS 检测环；只把 active 任务作为节点。
  const byId = new Map(active.map((t) => [t.proposedTaskId, t]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return false;
    if (visited.has(id)) return true;
    visiting.add(id);
    const task = byId.get(id);
    for (const dep of task?.dependencies ?? []) {
      if (!visit(dep)) return false;
    }
    visiting.delete(id);
    visited.add(id);
    return true;
  };
  for (const task of active) {
    if (!visit(task.proposedTaskId)) {
      errors.push("批准计划的任务依赖存在环");
      break;
    }
  }
  return errors;
}

/**
 * 从“已批准的分析快照”生成执行计划。绝不读取当前 AI 输出作为执行依据。
 * 参数只从 Phase 1.0 真实 AgentToolCall 快照取得；缺失参数直接 blocked，不猜测。
 */
export async function buildExecutionPlan(input: {
  scenarioId: string;
  approvalId: string;
  analysisId: string;
  analysisVersion: number;
  analysisInputFingerprint: string;
  baselineFingerprint: string;
  alternativePlan: unknown;
  executionLimits: ExecutionLimits;
}): Promise<ExecutionPlanSnapshot> {
  const plan = parsePlan(input.alternativePlan);
  if (!plan) throw new Error("批准方案不是合法的 not_executed 替代计划");
  const context = await buildCounterfactualContext(input.scenarioId);
  const baselineTasks = new Map(context.baseline.tasks.map((t) => [t.strategyId, t]));
  const calls = context.baseline.toolCalls;
  const blockedReasons: string[] = [];
  const steps: ExecutionPlanStep[] = [];
  const removedTaskIds = plan.tasks.filter((t) => t.action === "remove").map((t) => t.proposedTaskId);
  const activeTasks = plan.tasks.filter((t) => t.action !== "remove");

  const dependencyErrors = taskDependenciesValid(plan.tasks);
  blockedReasons.push(...dependencyErrors);

  const scope = (plan.constraintsCheck ?? {}) as { withinOriginalScope?: boolean; requiresHumanApproval?: boolean };
  if (scope.withinOriginalScope === false && !input.executionLimits.allowScopeExpansion) {
    blockedReasons.push("批准方案超出原始调查范围，但审批未允许 scope expansion");
  }

  for (const task of activeTasks) {
    const baselineId = task.baselineStrategyId ?? (baselineTasks.has(task.proposedTaskId) ? task.proposedTaskId : null);
    const baselineTask = baselineId ? baselineTasks.get(baselineId) : null;
    const taskCalls = baselineId ? calls.filter((c) => c.strategyTaskId === baselineId) : [];
    const tools = [...new Set(task.requiredTools ?? [])];
    for (const tool of tools) {
      let call = taskCalls.find((c) => c.tool === tool) ?? null;
      // replace_tool: 新工具没有历史参数，使用该任务最早的真实参数做严格 Schema 校验；不通过即 blocked。
      if (!call && task.action === "replace_tool") call = taskCalls[0] ?? null;
      const toolExists = Boolean(TOOL_DEFS[tool as ToolName]);
      let argsValid = false;
      let args: unknown = call?.args ?? {};
      let reason: string | null = null;
      if (!toolExists) {
        reason = `工具 ${tool} 不存在于真实工具注册表`;
      } else if (!call) {
        reason = `任务 ${task.proposedTaskId} 的工具 ${tool} 没有可审计的历史参数，拒绝猜测参数`;
      } else {
        const parsed = TOOL_DEFS[tool as ToolName].schema.safeParse(call.args ?? {});
        if (!parsed.success) {
          reason = `任务 ${task.proposedTaskId} 的工具 ${tool} 参数不符合真实 Schema：${parsed.error.issues.map((i) => i.message).join(";")}`;
        } else {
          args = parsed.data;
          argsValid = true;
        }
      }
      if (reason) blockedReasons.push(reason);
      steps.push({
        stepIndex: steps.length + 1,
        proposedTaskId: task.proposedTaskId,
        baselineStrategyId: baselineId,
        tool,
        args,
        status: reason ? "blocked" : "ready",
        reason,
        toolValid: toolExists,
        argsValid,
      });
    }
    if (tools.length > 0 && !baselineTask && task.action !== "add") {
      blockedReasons.push(`任务 ${task.proposedTaskId} 缺少基线任务 ${baselineId ?? "unknown"}`);
    }
  }

  if (steps.length > input.executionLimits.maxToolCalls) {
    blockedReasons.push(`执行计划工具调用 ${steps.length} 超过审批上限 ${input.executionLimits.maxToolCalls}`);
  }
  for (const task of plan.tasks as Array<AlternativeTask & { requiredTools?: string[] }>) {
    for (const tool of task.requiredTools ?? []) {
      if (!TOOL_DEFS[tool as ToolName]) blockedReasons.push(`任务 ${task.proposedTaskId} 使用未知工具 ${tool}`);
    }
  }

  const uniqueReasons = [...new Set(blockedReasons)];
  const executable = uniqueReasons.length === 0 && steps.length > 0 && steps.every((s) => s.status === "ready");
  const planSnapshot = {
    schemaVersion: "v210-phase1.2-execution-plan" as const,
    scenarioId: input.scenarioId,
    approvalId: input.approvalId,
    analysisId: input.analysisId,
    analysisVersion: input.analysisVersion,
    analysisInputFingerprint: input.analysisInputFingerprint,
    baselineFingerprint: input.baselineFingerprint,
    executable,
    steps,
    removedTaskIds,
    plannedTaskCount: activeTasks.length,
    expectedToolCallCount: steps.length,
    budget: {
      maxToolCalls: input.executionLimits.maxToolCalls,
      maxDurationMs: input.executionLimits.maxDurationMs,
    },
    blockedReasons: uniqueReasons,
  };
  // hash 只覆盖快照内容，不覆盖 planHash 自身；落库/读回后可再次计算校验。
  const planHash = hashJson(planSnapshot);
  return { ...planSnapshot, planHash };
}

/** 对落库后的执行计划快照重新计算 hash（排除 planHash 字段自身）。 */
export function hashExecutionPlanSnapshot(snapshot: ExecutionPlanSnapshot): string {
  const { planHash: _planHash, ...rest } = snapshot;
  return hashJson(rest);
}
