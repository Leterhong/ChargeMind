import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { Errors } from "@/lib/errors";
import { hashJson } from "@/lib/agent/counterfactual/counterfactual-metrics";
import {
  buildExecutionPlan,
  normalizeExecutionLimits,
  type ExecutionLimits,
  type ExecutionPlanSnapshot,
} from "./strategy-execution-plan";

export interface CreateStrategyApprovalInput {
  taskId: string;
  cityAdcode: string;
  scenarioId: string;
  analysisId: string;
  requestedBy: string;
  executionLimits?: unknown;
  expiresAt?: Date | null;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function toStrategyApprovalDto(row: {
  id: string; taskId: string; cityAdcode: string; scenarioId: string; analysisId: string;
  status: string; analysisVersion: number; analysisInputFingerprint: string; baselineFingerprint: string;
  alternativePlanHash: string; alternativePlan: unknown; executionLimits: unknown;
  requestedBy: string; decidedBy: string | null; decidedAt: Date | null; decisionNote: string | null;
  expiresAt: Date | null; createdAt: Date; updatedAt: Date;
}) {
  return {
    id: row.id,
    taskId: row.taskId,
    cityAdcode: row.cityAdcode,
    scenarioId: row.scenarioId,
    analysisId: row.analysisId,
    status: row.status,
    analysisVersion: row.analysisVersion,
    analysisInputFingerprint: row.analysisInputFingerprint,
    baselineFingerprint: row.baselineFingerprint,
    alternativePlanHash: row.alternativePlanHash,
    /** 审批创建时冻结的替代计划快照；前端只读展示，不能用于改写绑定。 */
    alternativePlanSnapshot: row.alternativePlan,
    executionLimits: row.executionLimits,
    requestedBy: row.requestedBy,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt,
    decisionNote: row.decisionNote,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function createStrategyApproval(input: CreateStrategyApprovalInput) {
  const analysis = await prisma.counterfactualAnalysis.findUnique({
    where: { id: input.analysisId },
    include: { scenario: { include: { task: { select: { id: true, cityAdcode: true, budget: true } } } } },
  });
  if (!analysis) throw Errors.notFound("反事实分析");
  if (analysis.scenario.taskId !== input.taskId || analysis.scenario.task.cityAdcode !== input.cityAdcode) {
    throw Errors.forbidden("分析不属于当前任务或城市");
  }
  if (analysis.scenarioId !== input.scenarioId) throw Errors.invalid("分析不属于该场景");
  if (analysis.status !== "completed" || analysis.validationStatus !== "ok") {
    throw Errors.invalid("只有 completed 且 validationStatus=ok 的反事实分析可以申请审批");
  }
  const plan = asObject(analysis.alternativePlan);
  if (!plan || plan.planningStatus !== "not_executed") throw Errors.invalid("分析没有合法替代计划，不能审批");

  const alternativePlanHash = hashJson(analysis.alternativePlan);
  const existing = await prisma.strategyApproval.findFirst({
    where: {
      scenarioId: input.scenarioId,
      analysisId: input.analysisId,
      alternativePlanHash,
      status: { in: ["pending", "approved"] },
    },
    orderBy: { createdAt: "desc" },
  });
  if (existing) {
    if (existing.status === "pending" && existing.expiresAt && existing.expiresAt.getTime() <= Date.now()) {
      await prisma.strategyApproval.update({ where: { id: existing.id }, data: { status: "expired" } });
    } else {
      return { approval: toStrategyApprovalDto(existing), created: false };
    }
  }

  const executionLimits = normalizeExecutionLimits(input.executionLimits, analysis.scenario.task.budget);
  const row = await prisma.strategyApproval.create({
    data: {
      taskId: input.taskId,
      cityAdcode: input.cityAdcode,
      scenarioId: input.scenarioId,
      analysisId: input.analysisId,
      status: "pending",
      analysisVersion: analysis.version,
      analysisInputFingerprint: analysis.inputFingerprint,
      baselineFingerprint: analysis.scenario.baselineFingerprint,
      alternativePlanHash,
      alternativePlan: analysis.alternativePlan as Prisma.InputJsonValue,
      executionLimits: executionLimits as unknown as Prisma.InputJsonValue,
      requestedBy: input.requestedBy,
      expiresAt: input.expiresAt ?? null,
    },
  });
  return { approval: toStrategyApprovalDto(row), created: true };
}

export async function listStrategyApprovals(input: { taskId: string; cityAdcode: string; scenarioId: string }) {
  const scenario = await prisma.counterfactualScenario.findUnique({ where: { id: input.scenarioId }, select: { taskId: true, cityAdcode: true } });
  if (!scenario) throw Errors.notFound("反事实场景");
  if (scenario.taskId !== input.taskId || scenario.cityAdcode !== input.cityAdcode) throw Errors.forbidden("场景不属于当前任务或城市");
  const rows = await prisma.strategyApproval.findMany({
    where: { scenarioId: input.scenarioId, taskId: input.taskId, cityAdcode: input.cityAdcode },
    orderBy: { createdAt: "desc" },
  });
  return rows.map(toStrategyApprovalDto);
}

export async function getStrategyApproval(input: { taskId: string; cityAdcode: string; scenarioId: string; approvalId: string }) {
  const row = await prisma.strategyApproval.findUnique({ where: { id: input.approvalId } });
  if (!row) throw Errors.notFound("策略审批");
  if (row.taskId !== input.taskId || row.cityAdcode !== input.cityAdcode || row.scenarioId !== input.scenarioId) {
    throw Errors.forbidden("审批不属于当前任务、城市或场景");
  }
  if (row.status === "pending" && row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
    const expired = await prisma.strategyApproval.update({ where: { id: row.id }, data: { status: "expired" } });
    return toStrategyApprovalDto(expired);
  }
  return toStrategyApprovalDto(row);
}

export async function decideStrategyApproval(input: {
  taskId: string;
  cityAdcode: string;
  scenarioId: string;
  approvalId: string;
  action: "approve" | "reject";
  note?: string;
  decidedBy: string;
}) {
  if (!input.decidedBy.trim()) throw Errors.forbidden("审批人身份为空，拒绝审批");
  const row = await prisma.strategyApproval.findUnique({ where: { id: input.approvalId } });
  if (!row) throw Errors.notFound("策略审批");
  if (row.taskId !== input.taskId || row.cityAdcode !== input.cityAdcode || row.scenarioId !== input.scenarioId) {
    throw Errors.forbidden("审批不属于当前任务、城市或场景");
  }
  if (row.status === "approved" || row.status === "rejected") {
    return { approval: toStrategyApprovalDto(row), changed: false };
  }
  if (row.status !== "pending") throw Errors.invalid(`审批状态 ${row.status} 不可决策`);
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
    const expired = await prisma.strategyApproval.update({ where: { id: row.id }, data: { status: "expired" } });
    return { approval: toStrategyApprovalDto(expired), changed: false };
  }
  // 当前权限系统只有单一管理员身份；审批路由只接受 requireAdmin 的真实会话，
  // AI/服务身份无法直接调用。审批人与申请人分别落库，供后续多角色模型迁移；
  // 引入多角色后应在此改为角色权限检查，而不是信任客户端字段。
  // 并发决策只能有一个成功（条件更新）；另一个返回当前状态、不产生二次副作用
  const claimed = await prisma.strategyApproval.updateMany({
    where: { id: row.id, status: "pending" },
    data: {
      status: input.action === "approve" ? "approved" : "rejected",
      decidedBy: input.decidedBy,
      decidedAt: new Date(),
      decisionNote: input.note?.slice(0, 2000) ?? null,
    },
  });
  if (claimed.count !== 1) {
    const latest = await prisma.strategyApproval.findUnique({ where: { id: row.id } });
    if (!latest) throw Errors.notFound("策略审批");
    return { approval: toStrategyApprovalDto(latest), changed: false };
  }
  const updated = await prisma.strategyApproval.findUniqueOrThrow({ where: { id: row.id } });
  return { approval: toStrategyApprovalDto(updated), changed: true };
}

export async function cancelStrategyApproval(input: { taskId: string; cityAdcode: string; scenarioId: string; approvalId: string }) {
  const row = await getStrategyApproval(input);
  if (row.status !== "pending") throw Errors.invalid(`审批状态 ${row.status} 不可取消`);
  const claimed = await prisma.strategyApproval.updateMany({ where: { id: row.id, status: "pending" }, data: { status: "cancelled" } });
  if (claimed.count !== 1) throw Errors.invalid("审批状态已变化，不可取消");
  const updated = await prisma.strategyApproval.findUniqueOrThrow({ where: { id: row.id } });
  return toStrategyApprovalDto(updated);
}

export async function getApprovedExecutionPlan(input: {
  taskId: string;
  cityAdcode: string;
  scenarioId: string;
  approvalId: string;
}): Promise<ExecutionPlanSnapshot> {
  const approval = await prisma.strategyApproval.findUnique({ where: { id: input.approvalId } });
  if (!approval) throw Errors.notFound("策略审批");
  if (approval.taskId !== input.taskId || approval.cityAdcode !== input.cityAdcode || approval.scenarioId !== input.scenarioId) {
    throw Errors.forbidden("审批不属于当前任务、城市或场景");
  }
  if (approval.status !== "approved") throw Errors.invalid("审批未通过，不能生成执行计划");
  if (approval.expiresAt && approval.expiresAt.getTime() <= Date.now()) throw Errors.invalid("审批已过期，不能生成执行计划");
  const limits = asObject(approval.executionLimits);
  const normalized = normalizeExecutionLimits(limits, { maxToolCalls: 28, maxMinutes: 6 });
  return buildExecutionPlan({
    scenarioId: approval.scenarioId,
    approvalId: approval.id,
    analysisId: approval.analysisId,
    analysisVersion: approval.analysisVersion,
    analysisInputFingerprint: approval.analysisInputFingerprint,
    baselineFingerprint: approval.baselineFingerprint,
    alternativePlan: approval.alternativePlan,
    executionLimits: normalized,
  });
}

export function getApprovalLimits(raw: unknown): ExecutionLimits {
  return normalizeExecutionLimits(raw, {});
}
